use super::*;

// Only packaged resources can be registered. No file paths or file contents from the UI.
macro_rules! packaged {
    ($name:literal) => {
        (
            include_str!(concat!(
                "../../../../docs/builtin-skills/candidates/",
                $name,
                "/SKILL.md"
            )),
            include_str!(concat!(
                "../../../../docs/builtin-skills/candidates/",
                $name,
                "/agents/openai.yaml"
            )),
        )
    };
}

pub(super) fn select(
    name: &str,
    agent: &str,
    params: &Value,
) -> Result<(Installed, BTreeMap<String, String>)> {
    let (body, policy) = match name {
        "wincmux-summary" => packaged!("wincmux-summary"),
        "wincmux-review" => packaged!("wincmux-review"),
        "wincmux-handoff" => packaged!("wincmux-handoff"),
        "wincmux-impact" => packaged!("wincmux-impact"),
        "wincmux-verify" => packaged!("wincmux-verify"),
        "wincmux-codegraph" => packaged!("wincmux-codegraph"),
        _ => return Err("Unknown built-in skill.".into()),
    };
    if params["name"] != name {
        return Err("Unknown built-in skill.".into());
    }
    let mut body = body.replace("\r\n", "\n");
    let mut files = BTreeMap::new();
    match agent {
        ".agents" => {
            files.insert(
                "agents/openai.yaml".to_owned(),
                policy.replace("\r\n", "\n"),
            );
        }
        ".claude" | ".cursor" if name == "wincmux-codegraph" => {}
        ".claude" | ".cursor" => {
            body = body.replacen("---\n", "---\ndisable-model-invocation: true\n", 1);
        }
        _ => return Err("Choose a supported agent.".into()),
    }
    files.insert("SKILL.md".to_owned(), body);
    let revision = digest(&serde_json::to_vec(&files)?);
    if let Some(expected) = params["revision"].as_str() {
        if expected != revision {
            return Err("The skill changed. Check for updates again.".into());
        }
    }
    let spec = Installed {
        source: format!("builtin:{name}"),
        folder: String::new(),
        name: name.into(),
        release: Release {
            revision,
            published: None,
        },
        installed: chrono_stamp()?,
        first_installed: None,
        files: files
            .iter()
            .map(|(k, v)| (k.clone(), digest(v.as_bytes())))
            .collect(),
        history: Vec::new(),
    };
    Ok((
        spec,
        files
            .into_iter()
            .map(|(k, v)| (k, STANDARD.encode(v)))
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_skills_respect_invocation_policy_and_preserve_edits() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        for name in [
            "wincmux-summary",
            "wincmux-review",
            "wincmux-handoff",
            "wincmux-impact",
            "wincmux-verify",
            "wincmux-codegraph",
        ] {
            let p = json!({"name":name});
            for agent in [".agents", ".claude", ".cursor"] {
                let (spec, files) = select(name, agent, &p)?;
                install_local(root, agent, None, &spec, &files)?;
                let dir = root.join(agent).join("skills").join(name);
                let path = dir.join("SKILL.md");
                let body = fs::read_to_string(&path)?;
                assert!(body.contains(&format!("name: {name}\n")));
                let automatic = name == "wincmux-codegraph";
                if agent == ".agents" {
                    assert!(fs::read_to_string(dir.join("agents/openai.yaml"))?
                        .contains(&format!("allow_implicit_invocation: {automatic}")));
                } else {
                    assert_eq!(body.contains("disable-model-invocation: true"), !automatic);
                }
                fs::write(&path, "my edits")?;
                assert!(install_local(root, agent, None, &spec, &files).is_err());
                assert!(
                    install_local(root, agent, Some(&spec.release.revision), &spec, &files)
                        .is_err()
                );
                assert_eq!(fs::read_to_string(&path)?, "my edits");
            }
        }
        assert!(select("../x", ".agents", &json!({"name":"../x"})).is_err());
        Ok(())
    }
}
