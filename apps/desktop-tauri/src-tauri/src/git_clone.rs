use crate::{
    store::{text, Result},
    terminal::hidden_command,
};
use serde_json::{json, Value};
use std::{fs, path::Path, process::Stdio};

fn repo_name(source: &str) -> Result<&str> {
    if source.chars().any(|c| c.is_control() || c.is_whitespace())
        || source.contains(['?', '#', '\\'])
    {
        return Err("Git 저장소 URL을 확인하세요.".into());
    }
    let path = if let Some(scp) = source
        .strip_prefix("git@")
        .filter(|_| !source.contains("://"))
    {
        let (host, path) = scp.split_once(':').ok_or("SSH 저장소 주소를 확인하세요.")?;
        if host.is_empty()
            || !host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
            || host.starts_with('-')
        {
            return Err("SSH 호스트 이름을 확인하세요.".into());
        }
        path
    } else {
        let url = tauri::Url::parse(source).map_err(|_| "Git 저장소 URL을 확인하세요.")?;
        if !matches!(url.scheme(), "https" | "http" | "ssh")
            || url.host_str().is_none()
            || url.password().is_some()
            || (url.scheme() != "ssh" && !url.username().is_empty())
        {
            return Err(
                "HTTPS 또는 SSH 저장소 URL을 입력하세요. 인증은 Git 자격 증명을 사용합니다.".into(),
            );
        }
        source
            .split_once("://")
            .and_then(|(_, rest)| rest.split_once('/'))
            .map(|(_, path)| path)
            .ok_or("저장소 이름이 없습니다.")?
    };
    let leaf = path.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    let name = leaf.strip_suffix(".git").unwrap_or(leaf);
    if name.is_empty() || name.ends_with('.') || name.chars().any(|c| "<>:\"|*".contains(c)) {
        return Err("저장소 폴더 이름을 확인하세요.".into());
    }
    Ok(name)
}

pub fn clone_into(params: &Value) -> Result<Value> {
    let source = text(params, "url")?.trim();
    let name = repo_name(source)?;
    let parent = Path::new(text(params, "parent")?);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("기존 상위 폴더를 선택하세요.".into());
    }
    let dest = parent.join(name);
    if dest.try_exists()? {
        return Err(format!("이미 존재하는 폴더입니다: {}", dest.display()).into());
    }
    let staging = tempfile::Builder::new()
        .prefix(".wincmux-clone-")
        .tempdir_in(parent)?;
    let result = hidden_command("git")
        .args(["clone", "--quiet", "--", source])
        .arg(staging.path())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "http:https:ssh")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Git 실행 실패: {e}"))?;
    if !result.status.success() {
        return Err(format!(
            "Git clone 실패: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        )
        .into());
    }
    fs::rename(staging.path(), &dest)?;
    Ok(json!({"path":dest,"name":name}))
}
