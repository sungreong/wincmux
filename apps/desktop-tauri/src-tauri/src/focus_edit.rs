use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

const CONFLICT: &str = "File changed on disk. Reopen it before saving.";
const INVALID: &str = "Only complete UTF-8 text files can be saved.";
const LIMIT: usize = 512 * 1024;

fn texts(p: &Value) -> Result<(&str, &str), String> {
    let get = |key: &str| {
        p[key]
            .as_str()
            .filter(|s| s.len() <= LIMIT && !s.contains('\0'))
            .ok_or_else(|| INVALID.to_string())
    };
    Ok((get("original")?, get("text")?))
}

pub fn local(root: &Path, p: &Value) -> wincmux_runtime::store::Result<Value> {
    static SAVES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = SAVES.lock().map_err(|_| "File is busy")?;
    let rel = p["relativePath"].as_str().ok_or(INVALID)?;
    if rel.contains(':') || rel.chars().any(char::is_control) || root.join(rel).is_symlink() {
        return Err(INVALID.into());
    }
    let file = crate::workspace_viewer::file_path(root, rel)?;
    let (old, new) = texts(p)?;
    let meta = file.metadata()?;
    if meta.permissions().readonly() || meta.len() != old.len() as u64 {
        return Err(CONFLICT.into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(file.parent().ok_or(INVALID)?)?;
    temp.write_all(new.as_bytes())?;
    temp.as_file().sync_all()?;
    let mut data = Vec::new();
    fs::File::open(&file)?
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut data)?;
    if old.as_bytes() != data || file != crate::workspace_viewer::file_path(root, rel)? {
        return Err(CONFLICT.into());
    }
    temp.persist(file).map_err(|e| e.error)?;
    Ok(json!({"ok":true}))
}

pub async fn remote(
    state: &crate::ssh_window::SshWindow,
    host: &crate::ssh_terminal::WorkspaceHost,
    root: &str,
    container: Option<&str>,
    item: &str,
    p: &Value,
) -> Result<Value, String> {
    static SAVES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = SAVES.lock().await;
    if item.is_empty()
        || item.chars().any(char::is_control)
        || !state.host().await?.same_connection(host)
    {
        return Err(INVALID.into());
    }
    let (old, new) = texts(p)?;
    if new.len() > 256 * 1024 || old.len() > 256 * 1024 {
        return Err(INVALID.into());
    }
    let digest = |data: &str| {
        Sha256::digest(data.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let before = digest(old);
    let after = digest(new);
    // File contents travel exclusively over stdin. A short upload must never replace the destination.
    let script = format!(
        r#"set -eu
umask 077
name={}
base=$(pwd -P)
test ! -L "$name" && test -f "$name" && test -w "$name" || exit 19
file=$(readlink -f -- "$name")
case "$file" in "${{base%/}}"/*) ;; *) exit 19;; esac
test "$(stat -c %u -- "$file")" = "$(id -u)" || exit 19
tmp=$(mktemp "${{file%/*}}/.wincmux-XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp"
digest() {{ hash=$(sha256sum < "$1") || exit 19; printf '%s' "${{hash%% *}}"; }}
test "$(digest "$tmp")" = "{after}" || exit 19
chgrp "$(stat -c %g -- "$file")" "$tmp"
chmod "$(stat -c %a -- "$file")" "$tmp"
if test "$(digest "$file")" != "{before}"; then printf changed; exit 0; fi
mv -fT -- "$tmp" "$file"
printf saved"#,
        crate::ssh_terminal::quote(item)
    );
    match host
        .upload(root, container, &script, new.as_bytes().to_vec())
        .await?
        .as_slice()
    {
        b"saved" => Ok(json!({"ok":true})),
        b"changed" => Err(CONFLICT.into()),
        _ => Err("Could not verify file save.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_is_confined_and_rejects_stale_or_incomplete_content() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("work");
        fs::create_dir(&root).unwrap();
        let file = root.join("메모.txt");
        fs::write(&file, "one").unwrap();
        let p = json!({"relativePath":"메모.txt","original":"one","text":"two"});
        assert!(local(&root, &p).is_ok());
        assert!(local(&root, &p).is_err());
        assert!(local(
            &root,
            &json!({"relativePath":"메모.txt","original":"two","text":"x\0y"})
        )
        .is_err());
        assert!(local(
            &root,
            &json!({"relativePath":"../work/메모.txt","original":"two","text":"bad"})
        )
        .is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "two");
    }
}
