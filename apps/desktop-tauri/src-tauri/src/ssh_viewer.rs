use crate::{
    ssh_terminal::{list_entries, quote, WorkspaceHost},
    ssh_window::SshWindow,
};
use base64::Engine;
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};
use tauri::AppHandle;

const PREVIEW: usize = 256 * 1024;
const MEDIA_PREVIEW: usize = 8 * 1024 * 1024;
const MAX_CONFIGURED_PREVIEW: usize = 64 * 1024 * 1024;
const PAGE: usize = 150;

fn locate_path_script(relative: &str) -> String {
    let path = if relative.is_empty() {
        ".".to_owned()
    } else {
        quote(&format!("./{relative}"))
    };
    format!(
        "base=$(pwd -P) || exit 1
         path={path}
         resolved=$(readlink -f -- \"$path\" 2>/dev/null) || {{ printf unavailable; exit 0; }}
         case \"$resolved\" in
             \"$base\"|\"${{base%/}}\"/*) ;;
             *) printf outside; exit 0 ;;
         esac
         if [ -L \"$path\" ] || {{ [ \"$path\" != . ] && [ \"$resolved\" != \"${{base%/}}${{path#.}}\" ]; }}; then printf unsupported
         elif [ -d \"$resolved\" ] && [ -x \"$resolved\" ]; then printf directory
         elif [ -f \"$resolved\" ] && [ -r \"$resolved\" ]; then printf file
         elif [ -e \"$resolved\" ] && ! [ -d \"$resolved\" ] && ! [ -f \"$resolved\" ]; then printf unsupported
         else printf unavailable
         fi"
    )
}

/// Direct-child name the caller wants to land on; anything that is not a plain name is ignored.
fn wanted_name(params: &Value) -> Option<&str> {
    params["wantedName"].as_str().filter(|name| {
        !name.is_empty()
            && name.len() <= 255
            && !matches!(*name, "." | "..")
            && !name
                .chars()
                .any(|ch| ch == '/' || ch == '\\' || ch.is_control())
    })
}

/// Same enumeration order and filters as `list_entries`, but only prints the 1-based position of `name`.
fn locate_entry_script(name: &str, extensions: Option<&str>) -> String {
    let extension_check = extensions
        .map(|pattern| format!("if [ \"$kind\" = f ]; then case \"$name\" in {pattern}) ;; *) continue;; esac; fi; "))
        .unwrap_or_default();
    format!(
        "LC_ALL=C; export LC_ALL; want={}; n=0;
        for name in * .[!.]* ..?*; do
            if [ -L \"$name\" ]; then kind=l;
            elif [ -d \"$name\" ]; then kind=d;
            elif [ -f \"$name\" ]; then kind=f;
            elif [ -e \"$name\" ]; then kind=s;
            else continue; fi;
            {extension_check}n=$((n+1));
            [ \"$name\" = \"$want\" ] && {{ printf '%s' \"$n\"; break; }};
        done; true",
        quote(name)
    )
}

fn safe_path_prefix(item: &str) -> String {
    format!("base=$(pwd -P) && item=$(readlink -f -- {}) && case \"$item\" in \"$base\"|\"${{base%/}}\"/*) ;; *) exit 19;; esac && ", quote(if item.is_empty() { "." } else { item }))
}

fn page_of_position(position: usize) -> Option<usize> {
    (position > 0).then(|| ((position - 1) / PAGE).min(500))
}

async fn file_exec(
    state: &SshWindow,
    host: &WorkspaceHost,
    root: &str,
    container: Option<&str>,
    script: &str,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let _user = UserFile::enter(&state.user_files);
    let _permit = match host {
        WorkspaceHost::Ssh(_) => Some(state.file_gate.acquire().await.map_err(|e| e.to_string())?),
        WorkspaceHost::Docker(_) => None,
    };
    if !state.host().await?.same_connection(host) {
        return Err("작업공간 연결이 변경되었습니다. 파일 목록을 다시 불러오세요.".into());
    }
    host.exec(root, container, script, limit).await
}

pub async fn action(state: &SshWindow, action: &str, params: &Value) -> Result<Value, String> {
    let (host, project) = state.project(params["source_terminal_id"].as_str()).await?;
    let root = &project.path;
    let container = project.container.as_deref();
    let item = params["relative"].as_str().unwrap_or("");
    let media_limit = params["maxPreviewBytes"]
        .as_u64()
        .and_then(|bytes| usize::try_from(bytes).ok())
        .unwrap_or(MEDIA_PREVIEW)
        .clamp(MEDIA_PREVIEW, MAX_CONFIGURED_PREVIEW);
    if item.len() > 4096
        || item.contains('\0')
        || item.split('/').any(|path| matches!(path, "." | ".."))
        || item.starts_with('/')
    {
        return Err("원격 폴더 안의 경로를 선택하세요.".into());
    }
    if action == "save-text" {
        let _user = UserFile::enter(&state.user_files);
        return crate::focus_edit::remote(state, &host, root, container, item, params).await;
    }
    if action == "viewer-probe" {
        let paths = probe_paths(params)?;
        return probe_exec(state, &host, root, container, &paths).await;
    }
    if action == "locate-path" {
        let bytes = file_exec(state, &host, root, container, &locate_path_script(item), 32).await?;
        let kind = match bytes.as_slice() {
            b"file" => "file",
            b"directory" => "directory",
            b"outside" => "outside",
            b"unavailable" => "unavailable",
            b"unsupported" => "unsupported",
            _ => return Err("경로 유형을 확인할 수 없습니다.".into()),
        };
        return Ok(json!({ "kind": kind }));
    }
    let mut page = params["page"].as_u64().unwrap_or(0).min(500) as usize;
    let extensions = selected_extensions(params)?;
    let extension_case = extensions
        .iter()
        .map(|ext| {
            format!(
                "*.{}",
                ext.chars()
                    .map(|ch| format!("[{}{}]", ch.to_ascii_lowercase(), ch.to_ascii_uppercase()))
                    .collect::<String>()
            )
        })
        .collect::<Vec<_>>()
        .join("|");
    let mut located = None;
    if action == "files" {
        if let Some(name) = wanted_name(params) {
            // One cheap pass finds the page holding the wanted child, instead of paging through the folder.
            let script = format!(
                "{} cd \"$item\" && ( {} )",
                safe_path_prefix(item),
                locate_entry_script(
                    name,
                    if extension_case.is_empty() {
                        None
                    } else {
                        Some(&extension_case)
                    }
                )
            );
            let found = file_exec(state, &host, root, container, &script, 64)
                .await
                .ok()
                .and_then(|bytes| String::from_utf8(bytes).ok())
                .and_then(|text| text.trim().parse::<usize>().ok())
                .and_then(page_of_position);
            if let Some(found) = found {
                page = found;
            }
            located = Some(found.is_some());
        }
    }
    let first = page * PAGE + 1;
    let last = first + PAGE;
    let extension_find = if extensions.is_empty() {
        String::new()
    } else {
        format!(
            " \\( {} \\)",
            extensions
                .iter()
                .map(|ext| format!("-iname {}", quote(&format!("*.{ext}"))))
                .collect::<Vec<_>>()
                .join(" -o ")
        )
    };
    let safe_path = safe_path_prefix(item);
    if action == "preview" {
        use crate::data_viewer as data;
        if let Some(kind) = data::format(item, params) {
            let cap = data::limit(&kind, media_limit);
            if data::streamed(&kind) {
                let first = data::records::position(params) + 1;
                let script = format!(
                    "{safe_path} test -f \"$item\" && tail -c +{first} -- \"$item\" | head -c {}",
                    cap + 1
                );
                let bytes = file_exec(state, &host, root, container, &script, cap + 4096).await?;
                let p = params.clone();
                return tokio::task::spawn_blocking(move || {
                    data::records::window(&bytes, &kind, &p, cap).map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| e.to_string())?;
            }
            let read = if data::database(&kind) {
                format!("(command -v python3 >/dev/null && python3 -I -S -c {} \"$item\" {cap} || printf NO_SNAPSHOT)",quote(include_str!("viewer_snapshot.py")))
            } else {
                format!("head -c {} -- \"$item\"", cap + 1)
            };
            let script = format!("{safe_path} test -f \"$item\" && {read}");
            let bytes = file_exec(state, &host, root, container, &script, cap + 4096).await?;
            if bytes.len() > cap || (data::database(&kind) && bytes == b"SNAPSHOT_TOO_LARGE") {
                return Ok(json!({"kind":"data","format":kind,"limit":cap}));
            }
            let p = params.clone();
            return tokio::task::spawn_blocking(move || {
                data::decode(bytes, &kind, &p).map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| e.to_string())?;
        }
    }
    let mut rule_prune = String::new();
    if matches!(action, "search" | "search-names") {
        let rules = crate::workspace_viewer::folder_rules(params)?;
        if crate::workspace_viewer::excluded_scope(item, &rules) {
            return Ok(json!({"items":[], "truncated":false}));
        }
        let literal = |s: &str| {
            quote(
                &s.replace('\\', "\\\\")
                    .replace('*', "\\*")
                    .replace('?', "\\?")
                    .replace('[', "\\["),
            )
        };
        let mut tests = Vec::new();
        for rule in rules {
            if rule.kind == "name" {
                tests.push(format!("\\( -type d -iname {} \\)", literal(&rule.value)));
            } else if let Some(path) = if item.is_empty() {
                Some(rule.value.as_str())
            } else {
                rule.value
                    .strip_prefix(item)
                    .and_then(|rest| rest.strip_prefix('/'))
            } {
                tests.push(format!("-path {}", literal(&format!("./{path}"))));
            }
        }
        if !tests.is_empty() {
            rule_prune = format!("\\( {} \\) -prune -o ", tests.join(" -o "));
        }
    }
    let script = match action {
        "copy-file" => {
            let destination = params["destination"]
                .as_str()
                .ok_or("대상 폴더를 선택하세요.")?;
            if item.is_empty()
                || item.chars().any(char::is_control)
                || destination.len() > 4096
                || destination.starts_with('/')
                || destination.chars().any(char::is_control)
                || destination
                    .split('/')
                    .any(|part| matches!(part, "." | ".."))
            {
                return Err("원격 폴더 안의 경로를 선택하세요.".into());
            }
            let dest = quote(if destination.is_empty() {
                "."
            } else {
                destination
            });
            format!(
                r#"{safe_path} test -f "$item" && dest=$(readlink -f -- {dest}) && test -d "$dest" && case "$dest" in "$base"|"${{base%/}}"/*) ;; *) exit 19;; esac || exit 19
name=${{item##*/}}
tmp=$(mktemp "$dest/.wincmux-copy.XXXXXXXX") || exit 1
trap 'rm -f -- "$tmp"' EXIT
cp -p -- "$item" "$tmp" || exit 1
stem=${{name%.*}}; ext=${{name#"$stem"}}
if [ -z "$stem" ]; then stem=$name; ext=''; fi
out=$name; i=1
while ! ln -T -- "$tmp" "$dest/$out" 2>/dev/null; do
  [ -e "$dest/$out" ] || [ -L "$dest/$out" ] || exit 1
  [ "$i" -le 9999 ] || exit 1
  if [ "$i" -eq 1 ]; then out="$stem (copy)$ext"; else out="$stem (copy $i)$ext"; fi
  i=$((i+1))
done
printf '%s' "$out""#
            )
        }
        "agent-skills" => {
            let provider = params["provider"]
                .as_str()
                .ok_or("에이전트를 선택하세요.")?;
            let roots = match provider {
                "claude" => ".claude/skills .claude/commands",
                "codex" => ".agents/skills .codex/skills",
                _ => return Err("Claude Code 또는 Codex를 선택하세요.".into()),
            };
            format!("for dir in {roots}; do [ -d \"$dir\" ] || continue; find \"$dir\" -type f \\( -name SKILL.md -o -name '*.md' \\) -exec sh -c 'for file do description=$(sed -n \"2,40p\" \"$file\" | sed -n \"s/^description:[[:space:]]*//p\" | head -n 1); printf \"%s\\\\0%s\\\\0\" \"$file\" \"$description\"; done' sh {{}} +; done")
        }
        "files" => format!(
            "{safe_path} cd \"$item\" && ( {} )",
            list_entries(
                false,
                first,
                last,
                if extension_case.is_empty() {
                    None
                } else {
                    Some(&extension_case)
                }
            )
        ),
        "preview" => format!(
            "{safe_path} test -f \"$item\" && head -c {} -- \"$item\"",
            if media_mime(item).is_some() || is_html(item) {
                media_limit + 1
            } else {
                PREVIEW + 1
            }
        ),
        "search" => {
            let query = params["query"].as_str().unwrap_or("");
            if query.trim().is_empty() || query.len() > 300 || query.chars().any(char::is_control) {
                return Err("한 줄 검색어를 1~300자로 입력하세요.".into());
            }
            let (dirs, files) = search_excludes(
                params["exclude"].as_str().unwrap_or(""),
                params["includeExcluded"] == true,
            )?;
            let dir_checks = dirs.join(" -o ");
            let file_checks = if files.is_empty() {
                String::new()
            } else {
                format!(" \\( {} \\)", files.join(" -a "))
            };
            let name_check = name_filter(params["pattern"].as_str().unwrap_or(""))?;
            format!("{safe_path} cd \"$item\" && find . {rule_prune}-type d \\( {dir_checks} \\) -prune -o -type f{file_checks}{extension_find}{name_check} -size -257k -exec grep -FIHinZ -m 6 -- {} {{}} + | cut -c1-1600 | head -n 151", quote(query))
        }
        "search-names" => {
            let query = params["query"].as_str().unwrap_or("").trim();
            if query.is_empty() {
                return Err("파일 이름 검색어를 1~200자로 입력하세요.".into());
            }
            let (dirs, files) = search_excludes(
                params["exclude"].as_str().unwrap_or(""),
                params["includeExcluded"] == true,
            )?;
            let file_checks = if files.is_empty() {
                String::new()
            } else {
                format!(" \\( {} \\)", files.join(" -a "))
            };
            let name_check = name_filter(query)?;
            format!("{safe_path} cd \"$item\" && find . {rule_prune}-type d \\( {} \\) -prune -o -type f{file_checks}{extension_find}{name_check} -print0 | head -c {}", dirs.join(" -o "), PREVIEW)
        }
        "git-status" => format!(
            r#"git rev-parse --show-prefix && git -c core.quotepath=false status --porcelain=v1 -z --no-renames --untracked-files=all -- . |
if sed -z -n '' </dev/null 2>/dev/null; then
    sed -z -n '{first},{last}p;{last}q'
else
    n=0
    while IFS= read -r -d '' entry; do
        n=$((n+1))
        [ "$n" -lt {first} ] && continue
        printf '%s\000' "$entry"
        [ "$n" -ge {last} ] && break
    done
    true
fi"#
        ),
        "git-diff" => {
            if item.is_empty() {
                return Err("변경 파일을 선택하세요.".into());
            }
            let staged = params["staged"] == true;
            let untracked = params["untracked"] == true;
            if untracked {
                format!("{safe_path} test -f \"$item\" && git --no-pager diff --no-color --no-ext-diff --no-textconv --no-index -- /dev/null \"$item\" | head -c {}", PREVIEW + 1)
            } else {
                format!("git --literal-pathspecs --no-pager diff --no-color --no-ext-diff --no-textconv {} -- {} | head -c {}", if staged { "--cached" } else { "" }, quote(item), PREVIEW + 1)
            }
        }
        _ => return Err("지원하지 않는 원격 작업입니다.".into()),
    };
    let mut bytes = file_exec(
        state,
        &host,
        root,
        container,
        &script,
        if action == "preview" && (media_mime(item).is_some() || is_html(item)) {
            media_limit + 4096
        } else {
            PREVIEW + 4096
        },
    )
    .await?;
    match action {
        "copy-file" => Ok(json!({"name":String::from_utf8_lossy(&bytes)})),
        "agent-skills" => {
            let provider = params["provider"].as_str().unwrap_or("");
            let items: Vec<_> = bytes.split(|&byte| byte == 0).collect::<Vec<_>>().chunks_exact(2)
                .take(100)
                .filter_map(|pair| {
                    let path = std::str::from_utf8(pair[0]).ok()?.trim_start_matches("./");
                    let name = if provider == "claude" && path.starts_with(".claude/commands/") && path.ends_with(".md") {
                        path.rsplit('/').next()?.strip_suffix(".md")?
                    } else if path.ends_with("/SKILL.md") {
                        path.rsplit('/').nth(1)?
                    } else { return None };
                    if name.is_empty() || !name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_') { return None; }
                    let description = String::from_utf8_lossy(pair[1]).trim().trim_matches(['"', '\'']).to_owned();
                    Some(json!({"command":format!("{}{name}", if provider == "claude" {"/"} else {"$"}),"description":description,"path":path}))
                }).collect();
            Ok(json!({"items":items,"path":root}))
        }
        "files" => {
            let mut items = bytes
                .split(|&byte| byte == 0)
                .filter(|entry| entry.len() > 1)
                .peekable();
            let page_index = page;
            let page: Vec<_> = items
                .by_ref()
                .take(PAGE)
                .filter_map(|entry| {
                    let name = std::str::from_utf8(&entry[1..]).ok()?;
                    let relative = if item.is_empty() {
                        name.into()
                    } else {
                        format!("{item}/{name}")
                    };
                    let kind = match entry[0] {
                        b'd' => "directory",
                        b'f' => "file",
                        b'l' => "link",
                        _ => "special",
                    };
                    Some(json!({"name":name,"relative":relative,"kind":kind}))
                })
                .collect();
            let mut result =
                json!({"items":page,"hasMore":items.peek().is_some(),"page":page_index});
            if let Some(found) = located {
                result["located"] = json!(found);
            }
            Ok(result)
        }
        "git-status" => {
            let end = bytes
                .iter()
                .position(|&byte| byte == b'\n')
                .ok_or("Git 저장소를 읽을 수 없습니다.")?;
            let prefix = String::from_utf8_lossy(&bytes[..end]);
            let mut entries = bytes[end + 1..]
                .split(|&byte| byte == 0)
                .filter(|entry| entry.len() >= 4)
                .peekable();
            let items: Vec<_> = entries
                .by_ref()
                .take(PAGE)
                .filter_map(|entry| {
                    let path = std::str::from_utf8(&entry[3..])
                        .ok()?
                        .strip_prefix(prefix.as_ref())?;
                    Some(json!({"status":String::from_utf8_lossy(&entry[..2]),"relative":path}))
                })
                .collect();
            Ok(json!({"items":items,"hasMore":entries.peek().is_some()}))
        }
        "search" => Ok(search_results(&bytes, item)),
        "search-names" => {
            let complete_len = bytes
                .iter()
                .rposition(|&byte| byte == 0)
                .map_or(0, |index| index + 1);
            let items: Vec<_> = bytes[..complete_len].split(|&byte| byte == 0).filter_map(|entry| {
                let path = std::str::from_utf8(entry).ok()?.strip_prefix("./")?;
                Some(json!({"relative": if item.is_empty() { path.to_owned() } else { format!("{item}/{path}") }}))
            }).take(PAGE + 1).collect();
            let truncated = bytes.len() >= PREVIEW || items.len() > PAGE;
            Ok(
                json!({"items":items.into_iter().take(PAGE).collect::<Vec<_>>(),"truncated":truncated}),
            )
        }
        _ => {
            if action == "preview" {
                if let Some(mime) = media_mime(item) {
                    if bytes.len() > media_limit {
                        return Ok(json!({"kind":"large"}));
                    }
                    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                    return Ok(
                        json!({"kind":if mime == "application/pdf" {"pdf"} else {"image"},"dataUrl":format!("data:{mime};base64,{encoded}")}),
                    );
                }
            }
            let html = action == "preview" && is_html(item);
            let limit = if html { media_limit } else { PREVIEW };
            let truncated = bytes.len() > limit;
            if html && truncated {
                return Ok(json!({"kind":"large"}));
            }
            bytes.truncate(limit);
            let is_binary = bytes.contains(&0) || std::str::from_utf8(&bytes).is_err();
            let kind = if html { "html" } else { "text" };
            Ok(
                json!({"kind":kind,"text":if is_binary { String::new() } else { String::from_utf8_lossy(&bytes).into_owned() },"binary":is_binary,"truncated":truncated}),
            )
        }
    }
}

const PROBE_MAX_PATHS: usize = 64;
const PROBE_MAX_BYTES: usize = 16 * 1024;
const PROBE_LIMIT: usize = 24 * 1024;

/// Validates the project-relative paths of a viewer-probe request ("" is the project root).
fn probe_paths(params: &Value) -> Result<Vec<String>, String> {
    let list = params["paths"]
        .as_array()
        .ok_or("확인할 경로 목록이 필요합니다.")?;
    if list.len() > PROBE_MAX_PATHS {
        return Err(format!(
            "한 번에 최대 {PROBE_MAX_PATHS}개 경로만 확인할 수 있습니다."
        ));
    }
    let paths = list
        .iter()
        .map(|value| {
            let path = value.as_str().ok_or("경로는 문자열이어야 합니다.")?;
            if path.len() > 4096
                || path.starts_with('/')
                || path.chars().any(char::is_control)
                || (!path.is_empty() && path.split('/').any(|part| matches!(part, "" | "." | "..")))
            {
                return Err("원격 폴더 안의 경로를 선택하세요.".to_owned());
            }
            Ok(path.to_owned())
        })
        .collect::<Result<Vec<_>, String>>()?;
    if paths.iter().map(String::len).sum::<usize>() > PROBE_MAX_BYTES {
        return Err("확인할 경로의 전체 길이가 너무 깁니다.".into());
    }
    Ok(paths)
}

/// One shell run for all paths, one output line each: "+stamp" or "-" (missing, unreadable,
/// outside the project, or reached through a symlink). Paths are single-quoted and never echoed.
/// The root skips resolution (pwd -P is already physical); other paths need readlink -f to stay
/// inside the root with no symlink component. stat is tried with the GNU format, then a BusyBox-safe
/// one; the stamp is type|size|inode|mtime[.ns]|ctime[.ns] straight from stat, no extra processes.
fn probe_script(paths: &[String]) -> String {
    let args = paths
        .iter()
        .map(|path| quote(path))
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        r#"base=$(pwd -P) || exit 1
set -- {args}
for rel do
  if [ -z "$rel" ]; then
    stat -c '+%F|%s|%i|%Y|%y|%Z|%z' -- . 2>/dev/null || stat -c '+%F|%s|%i|%Y|%Z' -- . 2>/dev/null || echo -
    continue
  fi
  path="./$rel"
  resolved=$(readlink -f -- "$path" 2>/dev/null) || {{ echo -; continue; }}
  case "$resolved" in
    "${{base%/}}"/*) ;;
    *) echo -; continue ;;
  esac
  if [ -L "$path" ] || [ "$resolved" != "${{base%/}}${{path#.}}" ]; then echo -; continue; fi
  stat -c '+%F|%s|%i|%Y|%y|%Z|%z' -- "$resolved" 2>/dev/null || stat -c '+%F|%s|%i|%Y|%Z' -- "$resolved" 2>/dev/null || echo -
done"#
    )
}

fn probe_stamps(bytes: &[u8], expected: usize) -> Result<Value, String> {
    let lines: Vec<&[u8]> = if bytes.is_empty() {
        Vec::new()
    } else {
        bytes
            .strip_suffix(b"\n")
            .ok_or("경로 상태를 확인할 수 없습니다.")?
            .split(|&byte| byte == b'\n')
            .collect()
    };
    if lines.len() != expected {
        return Err("경로 상태를 확인할 수 없습니다.".into());
    }
    let stamps: Vec<Value> = lines
        .into_iter()
        .map(|line| match line.split_first() {
            Some((b'+', stamp)) if !stamp.is_empty() => Value::String(
                String::from_utf8_lossy(stamp.strip_suffix(b"\r").unwrap_or(stamp)).into_owned(),
            ),
            _ => Value::Null,
        })
        .collect();
    Ok(json!({ "stamps": stamps }))
}

const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// Marks a user-initiated file request as in flight (SSH and Docker) so automatic probes yield.
/// Created before the request waits for the SSH gate, so a queued user request also wins.
struct UserFile<'a>(&'a std::sync::atomic::AtomicUsize);

impl<'a> UserFile<'a> {
    fn enter(counter: &'a std::sync::atomic::AtomicUsize) -> Self {
        counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Self(counter)
    }
}

impl Drop for UserFile<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

fn user_files_active(counter: &std::sync::atomic::AtomicUsize) -> bool {
    counter.load(std::sync::atomic::Ordering::SeqCst) > 0
}

/// Never queues: returns None (busy) while the SSH gate is taken.
fn probe_permit(gate: &tokio::sync::Semaphore) -> Option<tokio::sync::SemaphorePermit<'_>> {
    gate.try_acquire().ok()
}

/// Automatic check: answers {busy:true} at once if a user request is running or waiting, or if the
/// probe itself takes longer than PROBE_TIMEOUT, instead of delaying normal file requests.
async fn probe_exec(
    state: &SshWindow,
    host: &WorkspaceHost,
    root: &str,
    container: Option<&str>,
    paths: &[String],
) -> Result<Value, String> {
    let busy = || Ok(json!({ "busy": true }));
    if user_files_active(&state.user_files) {
        return busy();
    }
    let _permit = match host {
        WorkspaceHost::Ssh(_) => match probe_permit(&state.file_gate) {
            Some(permit) => Some(permit),
            None => return busy(),
        },
        WorkspaceHost::Docker(_) => None,
    };
    if !state.host().await?.same_connection(host) {
        return Err("작업공간 연결이 변경되었습니다. 파일 목록을 다시 불러오세요.".into());
    }
    match tokio::time::timeout(
        PROBE_TIMEOUT,
        host.exec(root, container, &probe_script(paths), PROBE_LIMIT),
    )
    .await
    {
        Ok(bytes) => probe_stamps(&bytes?, paths.len()),
        Err(_) => busy(),
    }
}

fn is_html(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("html" | "htm")
    )
}

fn search_results(bytes: &[u8], folder: &str) -> Value {
    let remaining = String::from_utf8_lossy(bytes);
    let mut items = vec![];
    let mut rows = remaining.as_ref();
    while let Some((path, result)) = rows.split_once('\0') {
        let Some((matched, rest)) = result.split_once('\n') else {
            break;
        };
        if let Some((number, text)) = matched.split_once(':') {
            if let (Some(relative), Ok(line)) = (path.strip_prefix("./"), number.parse::<usize>()) {
                let relative = if folder.is_empty() {
                    relative.to_owned()
                } else {
                    format!("{folder}/{relative}")
                };
                items.push(json!({"relative":relative,"line":line,"text":text}));
            }
        }
        rows = rest;
    }
    let truncated = items.len() > PAGE;
    items.truncate(PAGE);
    json!({"items":items,"truncated":truncated})
}

fn selected_extensions(params: &Value) -> Result<Vec<String>, String> {
    let Some(values) = params["extensions"].as_array() else {
        return Ok(Vec::new());
    };
    if values.len() > 64 {
        return Err("확장자는 최대 64개까지 선택하세요.".into());
    }
    values
        .iter()
        .map(|value| {
            let ext = value.as_str().ok_or("올바른 확장자를 선택하세요.")?;
            if ext.is_empty()
                || ext.len() > 12
                || !ext.bytes().all(|byte| byte.is_ascii_alphanumeric())
            {
                return Err("올바른 확장자를 선택하세요.".into());
            }
            Ok(ext.to_ascii_lowercase())
        })
        .collect()
}

fn name_filter(raw: &str) -> Result<String, String> {
    let value = raw.trim().replace('\\', "/");
    if value.is_empty() {
        return Ok(String::new());
    }
    if value.len() > 200
        || value.chars().any(char::is_control)
        || value.starts_with('/')
        || value.split('/').any(|part| matches!(part, "." | ".."))
    {
        return Err("파일 이름 또는 상대 경로 패턴을 200자 이하로 입력하세요.".into());
    }
    let pattern = if value.chars().any(|ch| matches!(ch, '*' | '?' | '[')) {
        value
    } else {
        format!("*{value}*")
    };
    if pattern.contains('/') {
        Ok(format!(" -ipath {}", quote(&format!("./{pattern}"))))
    } else {
        Ok(format!(" -iname {}", quote(&pattern)))
    }
}

fn search_excludes(
    raw: &str,
    include_excluded: bool,
) -> Result<(Vec<String>, Vec<String>), String> {
    if raw.len() > 1200 {
        return Err("제외 패턴은 1200자 이하로 입력하세요.".into());
    }
    let defaults: &[&str] = if include_excluded {
        &[]
    } else {
        crate::workspace_viewer::DEFAULT_SEARCH_EXCLUDED_DIRS
    };
    let mut dirs: Vec<_> = defaults
        .iter()
        .map(|name| format!("-iname {}", quote(name)))
        .collect();
    if dirs.is_empty() {
        dirs.push("-name '__wincmux_never__'".into());
    }
    let mut files = Vec::new();
    let mut user_count = 0;
    for entry in raw
        .split([',', '\n'])
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
    {
        if user_count >= 20 || entry.len() > 120 || entry.chars().any(char::is_control) {
            return Err("제외 패턴은 최대 20개, 항목당 120자까지 입력하세요.".into());
        }
        user_count += 1;
        let folder = entry.ends_with('/') || entry.ends_with("/**");
        let pattern = if entry.ends_with("/**") {
            entry.trim_end_matches("/**")
        } else {
            entry.trim_end_matches('/')
        };
        if pattern.is_empty()
            || pattern.starts_with('/')
            || pattern.split('/').any(|part| matches!(part, "." | ".."))
        {
            return Err("현재 폴더를 기준으로 한 제외 패턴을 입력하세요.".into());
        }
        let check = if entry.ends_with("/**") || pattern.contains('/') {
            format!("-path {}", quote(&format!("./{pattern}")))
        } else {
            format!("-name {}", quote(pattern))
        };
        if folder {
            dirs.push(check);
        } else {
            files.push(format!("! {check}"));
        }
    }
    Ok((dirs, files))
}

fn media_mime(path: &str) -> Option<&'static str> {
    match Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "pdf" => Some("application/pdf"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        is_html, locate_entry_script, media_mime, name_filter, page_of_position, probe_paths,
        probe_permit, probe_script, probe_stamps, search_excludes, search_results,
        selected_extensions, user_files_active, wanted_name, UserFile, PAGE,
    };

    #[test]
    fn wanted_child_maps_to_its_page() {
        assert_eq!(page_of_position(0), None);
        assert_eq!(page_of_position(1), Some(0));
        assert_eq!(page_of_position(PAGE), Some(0));
        assert_eq!(page_of_position(PAGE + 1), Some(1));
        assert_eq!(page_of_position(PAGE * 3 + 7), Some(3));
    }

    #[test]
    fn wanted_name_rejects_paths_and_controls() {
        assert_eq!(
            wanted_name(&serde_json::json!({"wantedName":"a b.txt"})),
            Some("a b.txt")
        );
        for bad in ["", ".", "..", "a/b", "a\\b", "x\ny"] {
            assert_eq!(
                wanted_name(&serde_json::json!({"wantedName":bad})),
                None,
                "{bad:?}"
            );
        }
        assert_eq!(wanted_name(&serde_json::json!({})), None);
    }

    #[test]
    fn locate_script_quotes_name_and_keeps_listing_order() {
        let script = locate_entry_script("it's", Some("*.[rR][sS]"));
        assert!(script.contains("want='it'\"'\"'s'"));
        assert!(script.contains("for name in * .[!.]* ..?*"));
        assert!(script.contains("case \"$name\" in *.[rR][sS])"));
        assert!(script.contains("[ \"$name\" = \"$want\" ]"));
    }

    #[test]
    fn media_types_are_limited_to_viewable_formats() {
        assert_eq!(media_mime("photo.PNG"), Some("image/png"));
        assert_eq!(media_mime("report.pdf"), Some("application/pdf"));
        assert_eq!(media_mime("report.docx"), None);
    }

    #[test]
    fn search_results_keep_the_folder_scope() {
        let output = b"./index.html\02:match\n";
        assert_eq!(
            search_results(output, "outputs/compare")["items"][0]["relative"],
            "outputs/compare/index.html"
        );
        assert_eq!(
            search_results(output, "")["items"][0]["relative"],
            "index.html"
        );
        assert_eq!(search_results(output, "")["items"][0]["line"], 2);
        assert_eq!(search_results(output, "")["items"][0]["text"], "match");
    }

    #[test]
    fn name_and_extension_filters_validate_remote_search() {
        assert_eq!(name_filter("report").unwrap(), " -iname '*report*'");
        assert_eq!(name_filter("src/*.py").unwrap(), " -ipath './src/*.py'");
        assert!(name_filter("../secret").is_err());
        assert_eq!(
            selected_extensions(&serde_json::json!({"extensions":["MD","py"]})).unwrap(),
            ["md", "py"]
        );
        assert!(selected_extensions(&serde_json::json!({"extensions":["../sh"]})).is_err());
    }

    #[test]
    fn probes_yield_to_user_requests_without_queueing() {
        use std::sync::atomic::AtomicUsize;
        let counter = AtomicUsize::new(0);
        assert!(!user_files_active(&counter));
        let first = UserFile::enter(&counter);
        let second = UserFile::enter(&counter);
        assert!(user_files_active(&counter));
        drop(first);
        assert!(user_files_active(&counter));
        drop(second);
        assert!(!user_files_active(&counter));
    }

    #[test]
    fn probe_never_waits_for_the_ssh_file_gate() {
        let gate = tokio::sync::Semaphore::new(1);
        let held = gate.try_acquire().unwrap();
        assert!(probe_permit(&gate).is_none());
        drop(held);
        assert!(probe_permit(&gate).is_some());
    }

    #[test]
    fn probe_accepts_root_and_limits_the_batch() {
        let ok = serde_json::json!({"paths":["", "src/main.rs", "a b/c'd"]});
        assert_eq!(probe_paths(&ok).unwrap(), ["", "src/main.rs", "a b/c'd"]);
        let many: Vec<String> = (0..65).map(|i| format!("f{i}")).collect();
        assert!(probe_paths(&serde_json::json!({"paths":many[..64]})).is_ok());
        assert!(probe_paths(&serde_json::json!({"paths":many})).is_err());
        assert!(probe_paths(&serde_json::json!({})).is_err());
        assert!(probe_paths(&serde_json::json!({"paths":[1]})).is_err());
    }

    #[test]
    fn probe_limits_total_path_size() {
        let long = "a".repeat(1000);
        let fits: Vec<&str> = std::iter::repeat(long.as_str()).take(16).collect();
        assert!(probe_paths(&serde_json::json!({"paths":fits})).is_ok());
        let over: Vec<&str> = std::iter::repeat(long.as_str()).take(17).collect();
        assert!(probe_paths(&serde_json::json!({"paths":over})).is_err());
    }

    #[test]
    fn probe_rejects_escapes_and_control_characters() {
        for bad in [
            "/etc/passwd",
            "../x",
            "a/../b",
            "./a",
            "a//b",
            "a/",
            "a\nb",
            "a\0b",
        ] {
            assert!(
                probe_paths(&serde_json::json!({"paths":[bad]})).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn probe_script_is_quoted_light_and_skips_root_resolution() {
        let script = probe_script(&["a'; rm -rf ~; '".into(), "$(id)".into(), String::new()]);
        assert!(script.contains(r#"set -- 'a'"'"'; rm -rf ~; '"'"'' '$(id)' ''"#));
        assert!(script.contains("readlink -f"));
        assert!(script.contains("[ -L \"$path\" ]"));
        // Root: stat runs directly on "." before any readlink.
        let root_branch = script.split("path=\"./$rel\"").next().unwrap();
        assert!(root_branch.contains("-- . 2>/dev/null"));
        assert!(!root_branch.contains("readlink"));
        // GNU format first, BusyBox-safe fallback, no per-path helper processes or ls output.
        assert!(script.contains("%y|%Z|%z") && script.contains("'+%F|%s|%i|%Y|%Z'"));
        for forbidden in ["eval", "| tr", "printf", "ls -", "find "] {
            assert!(!script.contains(forbidden), "{forbidden}");
        }
    }

    #[test]
    fn probe_output_keeps_order_and_maps_missing_to_null() {
        let bytes = b"+regular file|3|9|1|2\n-\n+directory|4096|2|5|6\n";
        assert_eq!(
            probe_stamps(bytes, 3).unwrap()["stamps"],
            serde_json::json!(["regular file|3|9|1|2", null, "directory|4096|2|5|6"])
        );
        assert_eq!(
            probe_stamps(b"+\n", 1).unwrap()["stamps"],
            serde_json::json!([null])
        );
        assert_eq!(
            probe_stamps(b"", 0).unwrap()["stamps"],
            serde_json::json!([])
        );
        assert!(probe_stamps(b"-\n", 2).is_err());
        assert!(probe_stamps(b"-", 1).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn probe_script_runs_in_a_project_root() {
        use std::{fs, os::unix::fs::symlink, process::Command};
        let root = std::env::temp_dir().join(format!("wincmux-probe-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("dir")).unwrap();
        fs::write(root.join("dir/file.txt"), "hi").unwrap();
        symlink("/etc", root.join("link")).unwrap();
        symlink("dir", root.join("alias")).unwrap();
        let paths: Vec<String> = [
            "",
            "dir",
            "dir/file.txt",
            "missing",
            "link",
            "alias/file.txt",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let output = Command::new("sh")
            .arg("-c")
            .arg(probe_script(&paths))
            .current_dir(&root)
            .output()
            .unwrap();
        let stamps = probe_stamps(&output.stdout, paths.len()).unwrap()["stamps"].clone();
        let _ = fs::remove_dir_all(&root);
        assert!(stamps[0].is_string() && stamps[1].is_string() && stamps[2].is_string());
        assert!(stamps[3].is_null() && stamps[4].is_null() && stamps[5].is_null());
        assert_ne!(stamps[1], stamps[2]);
    }

    #[test]
    fn exclusion_filters_separate_folders_and_files() {
        let (folders, files) =
            search_excludes("cache/, reports/**, *.min.js, assets/*.map", false).unwrap();
        assert!(folders.iter().any(|value| value == "-name 'cache'"));
        assert!(folders.iter().any(|value| value == "-iname 'node_modules'"));
        let (included, _) = search_excludes("cache/", true).unwrap();
        assert!(!included.iter().any(|value| value.contains("node_modules")));
        assert!(included.iter().any(|value| value == "-name 'cache'"));
        assert!(folders.iter().any(|value| value == "-path './reports'"));
        assert!(files.iter().any(|value| value == "! -name '*.min.js'"));
        assert!(files
            .iter()
            .any(|value| value == "! -path './assets/*.map'"));
        assert!(search_excludes("../secret/", false).is_err());
        assert!(is_html("index.HTML"));
    }
}

pub async fn download(state: &SshWindow, params: &Value, app: &AppHandle) -> Result<Value, String> {
    let (host, project) = state.project(params["source_terminal_id"].as_str()).await?;
    let item = params["relative"].as_str().ok_or("파일을 선택하세요.")?;
    if item.is_empty()
        || item.len() > 4096
        || item.contains('\0')
        || item.starts_with('/')
        || item.split('/').any(|part| matches!(part, "." | ".."))
    {
        return Err("원격 폴더 안의 파일을 선택하세요.".into());
    }
    let name = Path::new(item)
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("파일 이름을 확인하세요.")?
        .to_owned();
    let safe = format!("base=$(pwd -P) && item=$(readlink -f -- {}) && case \"$item\" in \"$base\"|\"${{base%/}}\"/*) ;; *) exit 19;; esac && test -f \"$item\" && ", quote(item));
    let container = project.container.as_deref();
    let size_output = file_exec(
        state,
        &host,
        &project.path,
        container,
        &format!("{safe}wc -c < \"$item\""),
        64,
    )
    .await?;
    let size: u64 = String::from_utf8(size_output)
        .map_err(|e| e.to_string())?
        .trim()
        .parse()
        .map_err(|_| "파일 크기를 확인할 수 없습니다.")?;
    let app = app.clone();
    let english = params["language"] == "en";
    let destination = tokio::task::spawn_blocking(move || {
        crate::download_destination::choose(&app, &name, english)
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(destination) = destination else {
        return Ok(json!({"cancelled":true}));
    };
    let temporary = destination.with_extension(format!("wincmux-{}.part", uuid::Uuid::new_v4()));
    let result = async {
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|e| e.to_string())?;
        let mut received = 0_u64;
        for index in 0..size.div_ceil(1024 * 1024) {
            let script =
                format!("{safe}dd if=\"$item\" bs=1048576 skip={index} count=1 2>/dev/null");
            let chunk = file_exec(
                state,
                &host,
                &project.path,
                container,
                &script,
                1024 * 1024 + 4096,
            )
            .await?;
            if chunk.is_empty() {
                return Err("파일 전송 중 원본이 변경되었습니다.".into());
            }
            output.write_all(&chunk).map_err(|e| e.to_string())?;
            received += chunk.len() as u64;
        }
        if received != size {
            return Err("파일 전송 중 원본 크기가 변경되었습니다.".into());
        }
        output.sync_all().map_err(|e| e.to_string())?;
        drop(output);
        fs::copy(&temporary, &destination).map_err(|e| e.to_string())?;
        Ok::<_, String>(json!({"path":destination,"size":size}))
    }
    .await;
    let _ = fs::remove_file(&temporary);
    result
}
