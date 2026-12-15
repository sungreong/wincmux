use crate::store::Result;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::providers::{events, relative};
fn target(root: &Path, provider: &str) -> Result<PathBuf> {
    let root = root.canonicalize()?;
    let path = root.join(relative(provider)?);
    for ancestor in [path.parent().ok_or("invalid hook path")?, path.as_path()] {
        if fs::symlink_metadata(ancestor).is_ok_and(|meta| meta.file_type().is_symlink()) {
            return Err("hook configuration is a link".into());
        }
    }
    Ok(path)
}

fn read(path: &Path) -> Result<Value> {
    if !path.exists() {
        return Ok(json!({}));
    }
    if fs::metadata(path)?.len() > 1024 * 1024 {
        return Err("hook configuration is too large".into());
    }
    let value: Value = serde_json::from_slice(&fs::read(path)?)?;
    if !value.is_object() {
        return Err("hook configuration must be a JSON object".into());
    }
    Ok(value)
}

fn command(core: &Path, provider: &str, event: &str) -> Value {
    if provider == "cursor-agent" {
        let quoted = core.to_string_lossy().replace('\'', "''");
        return json!({"command":format!("& '{quoted}' --agent-hook {provider} {event} --work-report | Out-Null"), "timeout":5});
    }
    if matches!(provider, "codex" | "gemini") {
        // PowerShell must wait for the GUI-subsystem binary so its parent remains verifiable.
        let quoted = core.to_string_lossy().replace('\'', "''");
        json!({"type":"command","command":format!("& '{quoted}' --agent-hook {provider} {event} --work-report | Out-Null"),"timeout":crate::providers::hook_timeout(provider)})
    } else {
        json!({"type":"command","command":core.to_string_lossy(),"args":["--agent-hook",provider,event,"--work-report"],"timeout":crate::providers::hook_timeout(provider)})
    }
}

fn group(provider: &str, event: &str, handler: Value) -> Value {
    if provider == "cursor-agent" {
        return handler;
    }
    let mut group = json!({"hooks":[handler]});
    if event == "Notification" {
        group["matcher"] = json!(crate::providers::notification_matcher(provider));
    }
    group
}

pub fn templates(core: &Path) -> Value {
    let mut configs = json!({});
    for p in crate::providers::REGISTRY
        .iter()
        .filter(|p| p.ui_enabled && p.hook_path.is_some())
    {
        if p.id == "cursor-agent" {
            configs[p.id]["version"] = json!(1);
        }
        for event in &p.events {
            configs[p.id]["hooks"][*event] =
                json!([group(p.id, event, command(core, p.id, event))]);
        }
    }
    configs
}

fn owned(value: &Value, provider: &str, event: &str) -> bool {
    let Some(raw) = value["command"].as_str() else {
        return false;
    };
    let core_name = |path: &str| {
        path.rsplit(['\\', '/'])
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case("wincmux-core.exe"))
    };
    if let Some(args) = value["args"].as_array() {
        return core_name(raw.trim_matches('"'))
            && (args.len() == 3 || (args.len() == 4 && args[3] == "--work-report"))
            && args[0] == "--agent-hook"
            && args[1] == provider
            && args[2] == event;
    }
    let Some(path) = raw
        .trim_end_matches(" | Out-Null")
        .trim_end_matches(" --work-report")
        .strip_suffix(&format!(" --agent-hook {provider} {event}"))
    else {
        return false;
    };
    // Match only the PowerShell and legacy quoted invocations WinCMux generated.
    if let Some(path) = path.strip_prefix("& '").and_then(|s| s.strip_suffix('\'')) {
        return !path.replace("''", "").contains('\'') && core_name(path);
    }
    path.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .is_some_and(|s| !s.contains('"') && core_name(s))
}

// Local and remote commands differ, but registration must mean one current
// WinCMux handler, under the right matcher, with no stale duplicates.
pub struct HookSpec<'a> {
    pub provider: &'a str,
    pub command: &'a dyn Fn(&str, &str) -> Value,
    pub owned: fn(&Value, &str, &str) -> bool,
}

impl HookSpec<'_> {
    fn valid(&self, groups: &[Value], event: &str, expected: &Value) -> bool {
        if self.provider == "cursor-agent" {
            let mut items = groups
                .iter()
                .filter(|item| (self.owned)(item, self.provider, event));
            return items.next() == Some(expected) && items.next().is_none();
        }
        let mut found = false;
        for group in groups {
            if let Some(items) = group["hooks"].as_array() {
                for item in items {
                    if !(self.owned)(item, self.provider, event) {
                        continue;
                    }
                    if found
                        || item != &expected["hooks"][0]
                        || group.get("matcher") != expected.get("matcher")
                    {
                        return false;
                    }
                    found = true;
                }
            }
        }
        found
    }

    fn expected(&self, event: &str) -> Value {
        group(self.provider, event, (self.command)(self.provider, event))
    }

    pub fn count(&self, value: &Value) -> usize {
        if self.provider == "cursor-agent" && value["version"] != 1 {
            return 0;
        }
        events(self.provider)
            .unwrap_or_default()
            .iter()
            .filter(|event| {
                value["hooks"][**event]
                    .as_array()
                    .is_some_and(|groups| self.valid(groups, event, &self.expected(event)))
            })
            .count()
    }

    pub fn merge(&self, value: &mut Value) -> std::result::Result<bool, String> {
        let names = events(self.provider)?;
        let mut changed = false;
        if self.provider == "cursor-agent" {
            if let Some(version) = value.get("version") {
                if version != 1 {
                    return Err("Unsupported Cursor hooks.json version".into());
                }
            } else {
                value["version"] = json!(1);
                changed = true;
            }
        }
        let hooks = value
            .as_object_mut()
            .ok_or("invalid hook configuration")?
            .entry("hooks")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or("hooks must be a JSON object")?;
        for &event in names {
            let groups = hooks
                .entry(event)
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or("hook event must be an array")?;
            let desired = self.expected(event);
            if self.valid(groups, event, &desired) {
                continue;
            }
            changed = true;
            if self.provider == "cursor-agent" {
                groups.retain(|item| !(self.owned)(item, self.provider, event));
                groups.push(desired);
                continue;
            }
            let mut replaced = false;
            groups.retain_mut(|group| {
                let same_matcher = group.get("matcher") == desired.get("matcher");
                let Some(items) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                    return true;
                };
                let before = items.len();
                items.retain_mut(|item| {
                    if !(self.owned)(item, self.provider, event) {
                        return true;
                    }
                    // Never change a matcher shared with a user's command.
                    if replaced || !same_matcher {
                        return false;
                    }
                    *item = desired["hooks"][0].clone();
                    replaced = true;
                    true
                });
                before == 0 || !items.is_empty()
            });
            if !replaced {
                groups.push(desired);
            }
        }
        Ok(changed)
    }
}

fn count(value: &Value, provider: &str, core: &Path) -> usize {
    if !core.is_file() {
        return 0;
    }
    HookSpec {
        provider,
        command: &|p, e| command(core, p, e),
        owned,
    }
    .count(value)
}

pub fn status(root: &Path, provider: &str) -> Result<Value> {
    status_for(root, provider, &std::env::current_exe()?)
}

fn status_for(root: &Path, provider: &str, core: &Path) -> Result<Value> {
    let path = target(root, provider)?;
    let found = count(&read(&path)?, provider, core);
    let total = events(provider)?.len();
    Ok(
        json!({"provider":provider,"path":path,"registered":found==total,"events":found,"total":total}),
    )
}

pub fn ensure(root: &Path, provider: &str, core: &Path) -> Result<Value> {
    if !core.is_file() {
        return Err("WinCMux core executable not found".into());
    }
    let path = target(root, provider)?;
    let mut value = read(&path)?;
    let changed = HookSpec {
        provider,
        command: &|p, e| command(core, p, e),
        owned,
    }
    .merge(&mut value)?;
    if changed {
        fs::create_dir_all(path.parent().ok_or("invalid hook path")?)?;
        fs::write(&path, serde_json::to_vec_pretty(&value)?)?;
    }
    let mut result = status_for(root, provider, core)?;
    result["changed"] = json!(changed);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn merges_without_replacing_other_hooks_and_is_idempotent() -> Result<()> {
        let root = std::env::temp_dir().join(format!("wincmux-hook-config-{}", crate::store::id()));
        fs::create_dir_all(root.join(".claude"))?;
        let path = root.join(".claude/settings.local.json");
        fs::write(
            &path,
            r#"{"permissions":{"allow":["Bash(ls)"]},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo existing"}]}]}}"#,
        )?;
        let file = root.join("wincmux-core.exe");
        fs::write(&file, "")?;
        let core = file.as_path();
        assert_eq!(ensure(&root, "claude", core)?["changed"], true);
        assert_eq!(ensure(&root, "claude", core)?["changed"], false);
        let value = read(&path)?;
        assert_eq!(value["permissions"]["allow"][0], "Bash(ls)");
        assert_eq!(value["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(status_for(&root, "claude", core)?["registered"], true);
        assert_eq!(ensure(&root, "codex", core)?["registered"], true);
        let codex_path = root.join(".codex/hooks.json");
        let codex = read(&codex_path)?;
        assert_eq!(
            codex["hooks"]["Stop"][0]["hooks"][0]["command"],
            format!(
                "& '{}' --agent-hook codex Stop --work-report | Out-Null",
                core.display().to_string().replace('\'', "''")
            )
        );
        assert_eq!(ensure(&root, "codex", core)?["changed"], false);
        let mut legacy = read(&codex_path)?;
        legacy["hooks"]["Stop"][0]["hooks"][0]["command"] = json!(
            r#"& 'C:\Program Files\WinCMux\wincmux-core.exe' --agent-hook codex Stop --work-report"#
        );
        assert_eq!(count(&legacy, "codex", core), 5);
        fs::write(&codex_path, serde_json::to_vec_pretty(&legacy)?)?;
        assert_eq!(ensure(&root, "codex", core)?["changed"], true);
        assert_eq!(
            read(&codex_path)?["hooks"]["Stop"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        legacy["hooks"]["Stop"][0]["hooks"][0]["command"] =
            json!(r#""C:\Program Files\WinCMux\wincmux-core.exe" --agent-hook codex Stop"#);
        fs::write(&codex_path, serde_json::to_vec_pretty(&legacy)?)?;
        assert_eq!(ensure(&root, "codex", core)?["changed"], true);
        assert_eq!(count(&read(&codex_path)?, "codex", core), 6);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn cursor_registration_preserves_user_commands_and_rejects_unknown_versions() {
        let core = Path::new("C:/WinCMux/wincmux-core.exe");
        let spec = HookSpec {
            provider: "cursor-agent",
            command: &|p, e| command(core, p, e),
            owned,
        };
        let user = json!({"command":"echo audit","matcher":"Read"});
        let mut config = json!({"hooks":{"stop":[user.clone()]}});
        assert!(spec.merge(&mut config).unwrap());
        assert_eq!(config["version"], 1);
        assert_eq!(config["hooks"]["stop"][0], user);
        assert!(config["hooks"]["stop"][1]["command"].is_string());
        assert!(!spec.merge(&mut config).unwrap());
        config["version"] = json!(2);
        let before = config.clone();
        assert!(spec.merge(&mut config).is_err());
        assert_eq!(config, before);
    }

    #[test]
    fn missing_or_moved_core_requires_repair() -> Result<()> {
        let root = std::env::temp_dir().join(format!("wincmux-hook-{}", crate::store::id()));
        let old = root.join("old").join("wincmux-core.exe");
        let new = root.join("New user's folder").join("wincmux-core.exe");
        for file in [&old, &new] {
            fs::create_dir_all(file.parent().unwrap())?;
            fs::write(file, "test")?;
        }
        for p in ["claude", "codex", "gemini", "cursor-agent"] {
            ensure(&root, p, &old)?;
            assert_eq!(status_for(&root, p, &new)?["registered"], false);
            assert_eq!(ensure(&root, p, &new)?["registered"], true);
            assert_eq!(ensure(&root, p, &new)?["changed"], false);
        }
        fs::remove_file(&new)?;
        for p in ["claude", "codex", "gemini", "cursor-agent"] {
            assert_eq!(status_for(&root, p, &new)?["registered"], false);
            assert!(ensure(&root, p, &new).is_err());
            assert_eq!(ensure(&root, p, &old)?["registered"], true);
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn repair_preserves_user_matcher_and_removes_duplicates() -> Result<()> {
        let root = std::env::temp_dir().join(crate::store::id());
        fs::create_dir_all(&root)?;
        let core = root.join("wincmux-core.exe");
        fs::write(&core, "fixture")?;
        for p in ["claude", "gemini"] {
            ensure(&root, p, &core)?;
            let path = target(&root, p)?;
            let mut v = read(&path)?;
            let ours = v["hooks"]["Notification"][0]["hooks"][0].clone();
            let other = json!({"type":"command","command":"echo keep"});
            v["hooks"]["Notification"] = json!([
                {"matcher":"idle_prompt","hooks":[other,ours]},
                {"hooks":[ours]}]);
            fs::write(&path, serde_json::to_vec(&v)?)?;
            assert_eq!(status_for(&root, p, &core)?["registered"], false);
            assert_eq!(ensure(&root, p, &core)?["registered"], true);
            let fixed = read(&path)?;
            assert_eq!(
                fixed["hooks"]["Notification"],
                json!([
                {"matcher":"idle_prompt","hooks":[other]},group(p,"Notification",ours)])
            );
            assert_eq!(ensure(&root, p, &core)?["changed"], false);
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
