use super::*;

pub(super) struct Snapshot {
    size: usize,
    paths: usize,
    visited: usize,
    files: BTreeMap<String, String>,
    hashes: BTreeMap<String, String>,
}

impl Snapshot {
    pub(super) fn fingerprints(&self) -> &BTreeMap<String, String> {
        &self.hashes
    }

    fn new() -> Self {
        Self {
            size: 0,
            paths: 0,
            visited: 0,
            files: BTreeMap::new(),
            hashes: BTreeMap::new(),
        }
    }

    fn add(&mut self, path: &Path, reader: impl Read) -> Result<()> {
        let path = path
            .to_str()
            .ok_or("Invalid skill file path.")?
            .replace('\\', "/");
        if path.len() > 220 || !path.split('/').all(segment) {
            return Err("Invalid skill file path.".into());
        }
        self.paths += path.len();
        if self.paths > MAX_SKILL_PATH_BYTES
            || self.files.len() >= MAX_SKILL_FILES
            || self
                .files
                .keys()
                .any(|name| name.eq_ignore_ascii_case(&path))
        {
            return Err("The selected skill contains too many files or is too large.".into());
        }
        let mut bytes = Vec::new();
        reader
            .take((MAX_SKILL - self.size + 1) as u64)
            .read_to_end(&mut bytes)?;
        self.size += bytes.len();
        if self.size > MAX_SKILL {
            return Err("The skill exceeds the 100.66 MB safety limit.".into());
        }
        self.hashes.insert(path.clone(), digest(&bytes));
        self.files.insert(path, STANDARD.encode(bytes));
        Ok(())
    }

    pub(super) fn local(root: &Path) -> Result<Self> {
        fn walk(root: &Path, folder: &Path, result: &mut Snapshot) -> Result<()> {
            for entry in fs::read_dir(folder)? {
                result.visited += 1;
                if result.visited > 4096 {
                    return Err(
                        "The selected skill contains too many files or is too large.".into(),
                    );
                }
                let path = entry?.path();
                if path == root.join(META) {
                    continue;
                }
                let relative = path.strip_prefix(root)?;
                if relative.components().count() > 32 || !plain(&path)? {
                    return Err("Invalid skill file path.".into());
                }
                if path.is_dir() {
                    walk(root, &path, result)?;
                } else if path.is_file() {
                    result.add(relative, fs::File::open(&path)?)?;
                } else {
                    return Err("Invalid skill file path.".into());
                }
            }
            Ok(())
        }
        let mut snapshot = Self::new();
        walk(root, root, &mut snapshot)?;
        Ok(snapshot)
    }

    pub(super) fn from_tar(bytes: &[u8]) -> Result<Self> {
        let mut snapshot = Self::new();
        for record in tar::Archive::new(bytes).entries()? {
            let record = record?;
            if record.header().entry_type().is_dir() {
                continue;
            }
            if !record.header().entry_type().is_file() || record.size() > MAX_SKILL as u64 {
                return Err("Invalid skill file path.".into());
            }
            let path = record.path()?.into_owned();
            let path = path.strip_prefix(".").unwrap_or(&path);
            if path == Path::new(META) {
                continue;
            }
            snapshot.add(path, record)?;
        }
        Ok(snapshot)
    }

    pub(super) fn save(
        self,
        root: &Path,
        name: &str,
        previous: Option<Installed>,
        origin: &str,
        decision: &Value,
    ) -> Result<Value> {
        if !self.files.contains_key("SKILL.md") {
            return Err(MISSING_SKILL_DOCUMENT.into());
        }
        let mut params = decision.clone();
        params["workspace_origin"] = json!(origin);
        let skill = if let Some(stored) =
            previous.filter(|spec| spec.files == self.hashes && source(&spec.source).is_ok())
        {
            stored
        } else {
            Installed {
                name: name.into(),
                folder: String::new(),
                source: format!("workspace:{origin}"),
                installed: chrono_stamp()?,
                first_installed: None,
                release: Release {
                    revision: String::new(),
                    published: None,
                },
                files: self.hashes,
                history: Vec::new(),
            }
        };
        library::remember(root, skill, self.files, &params)
    }
}
