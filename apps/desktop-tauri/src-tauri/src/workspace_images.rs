use crate::{assets::IMAGE_LIMIT, ssh_window::SshWindow};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use uuid::Uuid;

const UPLOAD_FORMAT: &str = "%Y-%m-%d_%H%M%S";

pub fn image_name(id: &str, ext: &str, at: std::time::SystemTime) -> String {
    let uploaded = chrono::DateTime::<chrono::Local>::from(at);
    format!("{}_{id}.{ext}", uploaded.format(UPLOAD_FORMAT))
}

pub(crate) fn image(data: &str) -> Result<(&'static str, Vec<u8>), String> {
    let (header, payload) = data.split_once(',').ok_or("Invalid image")?;
    if payload.len() > IMAGE_LIMIT as usize * 4 / 3 + 8 {
        return Err("The image exceeds 20 MiB.".into());
    }
    let bytes = STANDARD
        .decode(payload)
        .map_err(|_| "Invalid image encoding")?;
    if bytes.len() > IMAGE_LIMIT as usize {
        return Err("The image exceeds 20 MiB.".into());
    }
    use image::ImageFormat::*;
    let ext = match (header, image::guess_format(&bytes).ok()) {
        ("data:image/png;base64", Some(Png)) => "png",
        ("data:image/jpeg;base64", Some(Jpeg)) => "jpeg",
        ("data:image/gif;base64", Some(Gif)) => "gif",
        ("data:image/webp;base64", Some(WebP)) => "webp",
        _ => return Err("Unsupported image format".into()),
    };
    Ok((ext, bytes))
}

fn filename(name: &str) -> Result<&str, String> {
    let (stem, ext) = name.split_once('.').ok_or("Invalid image ID")?;
    // Earlier uploads used a bare UUID. Never accept arbitrary filename prefixes.
    let stem = if let Some((stamp, id)) = stem.rsplit_once('_') {
        let at = chrono::NaiveDateTime::parse_from_str(stamp, UPLOAD_FORMAT)
            .map_err(|_| "Invalid image ID")?;
        if at.format(UPLOAD_FORMAT).to_string() != stamp {
            return Err("Invalid image ID".into());
        }
        id
    } else {
        stem
    };
    if !matches!(ext, "png" | "jpeg" | "gif" | "webp")
        || Uuid::parse_str(stem).is_err()
        || stem.len() != 36
    {
        return Err("Invalid image ID".into());
    }
    Ok(name)
}

// All writes, including staging, stay relative to the verified images directory.
fn script(folder: &str, create: bool, body: &str) -> String {
    let mkdir = if create {
        r#"[ -d "$part" ] || mkdir "$part" || [ -d "$part" ] || exit 1"#
    } else {
        r#"[ -d "$part" ] || exit 0"#
    };
    format!(
        r#"set -eu
umask 077
unset CDPATH
expected=$(pwd -P)
if [ "$expected" = / ]; then expected=''; fi
for part in .wincmux input-assets {folder}; do
  [ ! -L "$part" ] || {{ echo 'Invalid workspace image path.' >&2; exit 1; }}
  {mkdir}
  cd -P "$part" || exit 1
  expected="$expected/$part"
  [ "$(pwd -P)" = "$expected" ] || {{ echo 'Invalid workspace image path.' >&2; exit 1; }}
done
{body}"#
    )
}

fn asset_name(name: &str) -> Result<&str, String> {
    if let Some(id) = name.strip_suffix(".md") {
        if id.len() == 36 && Uuid::parse_str(id).is_ok() {
            return Ok(name);
        }
        return Err("Invalid snippet ID".into());
    }
    filename(name)
}

// Keep labels separate so renaming a resource never breaks a queued CLI path.
fn label_script(params: &Value) -> String {
    let title: String = params["title"]
        .as_str()
        .unwrap_or("")
        .trim()
        .chars()
        .take(120)
        .collect();
    if title.is_empty() {
        return String::new();
    }
    let label = STANDARD.encode(title);
    format!(
        r#"label=".$file.{}.tmp"
set -C
printf '%s' '{label}' > "$label"
mv -f "$label" ".$file.title"
"#,
        Uuid::new_v4()
    )
}

fn list_script(folder: &str) -> String {
    script(
        folder,
        false,
        r#"for file in *; do
  case "$file" in *[!0-9a-zA-Z._-]*|*..*) continue;; esac
  case "$file" in *.md|*.png|*.jpeg|*.webp|*.gif) ;; *) continue;; esac
  [ -f "$file" ] && [ ! -L "$file" ] || continue
  info=$(stat -c '%s %Y' "./$file") || continue
  printf '%s %s ' "$file" "$info"
  if [ -f ".$file.title" ] && [ ! -L ".$file.title" ]; then
    head -c 640 ".$file.title" | tr -cd 'A-Za-z0-9+/='
  fi
  printf '\n'
done"#,
    )
}

fn listed_asset(folder: &str, line: &str) -> Option<Value> {
    let mut fields = line.split_whitespace();
    let name = asset_name(fields.next()?).ok()?;
    let snippet = name.ends_with(".md");
    if snippet != (folder == "snippets") {
        return None;
    }
    let size = fields.next()?.parse::<u64>().ok()?;
    let created = chrono::DateTime::from_timestamp(fields.next()?.parse().ok()?, 0)?;
    let title = fields
        .next()
        .and_then(|s| STANDARD.decode(s).ok())
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or_else(|| name.to_owned());
    let relative = format!(".wincmux/input-assets/{folder}/{name}");
    Some(
        json!({"id":name,"title":title,"type":if snippet{"text"}else{"image"},
        "relative_path":relative,"size":size,"created_at":created.to_rfc3339(),"preview":relative}),
    )
}

pub async fn action(state: &SshWindow, op: &str, params: &Value) -> Result<Value, String> {
    let terminal = params["id"].as_str().ok_or("Missing terminal")?;
    let (host, project) = state.project(Some(terminal)).await?;
    let root = project.path.trim_end_matches('/');
    if !project.path.starts_with('/') || root.chars().any(char::is_control) {
        return Err("Invalid workspace image path.".into());
    }
    let container = project.container.as_deref();
    if op == "assets-list" {
        let mut assets = Vec::new();
        for folder in ["images", "snippets"] {
            let rows = host
                .exec(
                    &project.path,
                    container,
                    &list_script(folder),
                    16 * 1024 * 1024,
                )
                .await?;
            assets.extend(
                String::from_utf8_lossy(&rows)
                    .lines()
                    .filter_map(|line| listed_asset(folder, line)),
            );
        }
        assets.sort_by(|a, b| b["created_at"].as_str().cmp(&a["created_at"].as_str()));
        return Ok(json!({"assets":assets}));
    }
    if matches!(op, "image-save" | "snippet-save") {
        let (folder, name, bytes) = if op == "snippet-save" {
            let text = params["content"].as_str().ok_or("Missing text")?;
            if text.trim().is_empty() || text.len() > 2 * 1024 * 1024 {
                return Err("Enter text up to 2 MiB.".into());
            }
            (
                "snippets",
                format!("{}.md", Uuid::new_v4()),
                text.as_bytes().to_vec(),
            )
        } else {
            let (ext, bytes) = image(params["dataUrl"].as_str().ok_or("Missing image")?)?;
            let name = image_name(
                &Uuid::new_v4().to_string(),
                ext,
                std::time::SystemTime::now(),
            );
            ("images", name, bytes)
        };
        let label = label_script(params);
        let size = bytes.len();
        let upload = script(
            folder,
            true,
            &format!(
                r#"set -C
if [ ! -e .gitignore ] && [ ! -L .gitignore ]; then
  printf '*\n' > .gitignore || exit 1
fi
file='{name}'
tmp=".$file.part"
[ ! -e "$file" ] && [ ! -L "$file" ] && [ ! -L "$tmp" ] || exit 1
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
[ "$(wc -c < "$tmp")" -eq {size} ] || exit 1
{label}
mv "$tmp" "$file"
printf saved"#
            ),
        );
        let result = host
            .upload(&project.path, container, &upload, bytes)
            .await?;
        if result != b"saved" {
            return Err("Image save failed".into());
        }
        return Ok(
            json!({"asset":{"id":name,"size":size,"title":params["title"],"type":if folder=="images"{"image"}else{"text"},"relative_path":format!(".wincmux/input-assets/{folder}/{name}")},"cliPath":format!("{root}/.wincmux/input-assets/{folder}/{name}")}),
        );
    }
    let name = asset_name(params["assetId"].as_str().ok_or("Missing asset ID")?)?;
    let folder = if name.ends_with(".md") {
        "snippets"
    } else {
        "images"
    };
    let check = format!("file='{name}'; [ -f \"$file\" ] && [ ! -L \"$file\" ] || exit 1;");
    match op {
        "asset-title" => {
            let label = label_script(params);
            if label.is_empty() {
                return Err("Enter a title.".into());
            }
            let rename = script(folder, false, &format!("{check} {label}printf saved"));
            if host.exec(&project.path, container, &rename, 4096).await? != b"saved" {
                return Err("Missing asset".into());
            }
            Ok(json!({"ok":true}))
        }
        "snippet-read" if folder == "snippets" => {
            let read = script(folder, false, &format!("{check} head -c 2097153 \"$file\""));
            let bytes = host
                .exec(&project.path, container, &read, 2 * 1024 * 1024)
                .await?;
            Ok(json!({"content":String::from_utf8_lossy(&bytes)}))
        }
        "image-read" if folder == "images" => {
            let read = script(
                folder,
                false,
                &format!("{check} head -c {} \"$file\"", IMAGE_LIMIT + 1),
            );
            let bytes = host
                .exec(&project.path, container, &read, IMAGE_LIMIT as usize)
                .await?;
            let mime = format!("image/{}", name.split_once('.').unwrap().1);
            Ok(json!({"data_url":crate::assets::image_url(&bytes,&mime)}))
        }
        "image-delete" | "snippet-delete" => {
            let remove = script(
                folder,
                false,
                &format!("{check} rm \"$file\"; rm -f \".$file.title\""),
            );
            host.exec(&project.path, container, &remove, 4096).await?;
            Ok(json!({"ok":true}))
        }
        _ => Err("Unknown image action".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lists_images_and_text_with_titles_without_changing_paths() {
        let label = STANDARD.encode("한글 제목");
        for (folder, ext) in [("images", "png"), ("images", "webp"), ("snippets", "md")] {
            let name = format!("{}.{ext}", Uuid::new_v4());
            let row = listed_asset(folder, &format!("{name} 150 1700000000 {label}")).unwrap();
            assert_eq!(row["id"], name);
            assert_eq!(row["title"], "한글 제목");
            assert_eq!(
                row["relative_path"],
                format!(".wincmux/input-assets/{folder}/{name}")
            );
        }
        assert!(listed_asset("images", "../invalid.png 1 1700000000").is_none());
    }
    #[test]
    fn image_actions_only_accept_generated_names() {
        let name = format!("{}.png", Uuid::new_v4());
        assert!(filename(&name).is_ok());
        assert!(filename(&format!("2026-12-19_235959_{name}")).is_ok());
        assert!(filename(&format!("2026-02-30_235959_{name}")).is_err());
        assert!(filename(&format!("2026-12-19_250001_{name}")).is_err());
        assert!(filename(&format!("../../_{name}")).is_err());
        for bad in [
            "../a.png",
            "file.png",
            "a;pwd.png",
            &format!("../{name}"),
            &format!("{name}.sh"),
        ] {
            assert!(filename(bad).is_err());
        }
        assert!(image("data:image/png;base64,Zm9v").is_err());
        assert!(image("data:image/jpeg;base64,iVBORw0KGgo=").is_err());
    }
}
