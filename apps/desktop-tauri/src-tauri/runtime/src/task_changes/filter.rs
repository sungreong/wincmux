//! 수집에서 제외할 경로와 내용.

const SKIPPED_DIRS: &[&str] = &[
    ".git",
    ".ssh",
    ".aws",
    ".azure",
    ".gnupg",
    ".kube",
    "secrets",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "obj",
    "coverage",
    "artifacts",
    ".next",
    ".nuxt",
    ".gradle",
    ".terraform",
    ".venv",
    "venv",
    "__pycache__",
];

const SECRET_NAMES: &[&str] = &[
    ".git",
    ".envrc",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "_netrc",
    ".git-credentials",
    ".htpasswd",
];

const SECRET_EXTENSIONS: &[&str] = &[
    "env", "pem", "key", "p8", "p12", "pfx", "jks", "keystore", "ppk", "kdbx", "asc", "gpg",
    "tfstate", "tfvars",
];

/// 이름에 credential/secret 등이 있어도 소스 코드는 남기고 데이터 파일만 제외한다.
const DATA_EXTENSIONS: &[&str] = &[
    "",
    "json",
    "yaml",
    "yml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "txt",
    "xml",
    "properties",
    "csv",
    "db",
];

pub(super) fn excluded_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let mut parts = lower.split('/').rev();
    let name = parts.next().unwrap_or_default();
    if parts.any(|dir| SKIPPED_DIRS.contains(&dir)) {
        return true;
    }
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, extension),
        _ => (name, ""),
    };
    SECRET_NAMES.contains(&name)
        || name == ".env"
        || name.starts_with(".env.")
        || ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        || SECRET_EXTENSIONS.contains(&extension)
        || name.contains(".tfstate.")
        || (DATA_EXTENSIONS.contains(&extension)
            && ["credential", "secret", "service-account", "service_account"]
                .iter()
                .any(|word| stem.contains(word)))
}

/// UTF-8 텍스트이면서 private key가 아닌 내용만 돌려준다.
pub(super) fn safe_text(bytes: Vec<u8>) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8(bytes).ok()?;
    let private_key = text.lines().any(|line| {
        let line = line.trim();
        line.starts_with("-----BEGIN ") && line.contains("PRIVATE KEY")
    });
    (!private_key).then_some(text)
}
