use serde_json::{json, Value};

type Tool = (&'static str, &'static str, &'static str); // 그룹, 이름, 설명

const START: &str = "wincmux_start_terminal";
static TOOLS: [Tool; 4] = [
    (
        "system",
        "wincmux_status",
        "현재 패널의 연결 상태를 조회합니다.",
    ),
    (
        "system",
        "wincmux_help",
        "허용된 도구의 인자와 예시를 조회합니다.",
    ),
    (
        "terminals",
        "wincmux_list_terminals",
        "현재 패널만 조회합니다.",
    ),
    (
        "terminals",
        START,
        "현재 패널 오른쪽에 같은 작업 폴더의 셸을 한 번 엽니다. 입력 전송이나 대상 지정은 지원하지 않습니다.",
    ),
];

const GUIDE: &str = "wincmux_mode에서 groups → tools → describe → run 순서로 호출합니다. \
    변경 후에는 refresh로 다시 확인합니다. arguments는 비워 둡니다.";

#[derive(Clone, Copy)]
pub(super) enum ShellAccess {
    ReadOnly,
    Once,
    Created,
    Spent,
}

pub(super) enum Dispatch {
    Message(Value),
    StartShell(Value),
}
enum Output {
    Data(Value),
    StartShell,
}

#[derive(Clone, Copy)]
pub(super) struct Scope {
    pub shell: ShellAccess,
    pub ssh: bool,
    pub docker: bool,
    pub agent: &'static str,
}

/// 인증되고 살아 있는 패널에서만 호출합니다. `pane`은 공개용 가명입니다.
pub(super) fn respond(req: &Value, settings: &Value, pane: &str, scope: Scope) -> Option<Dispatch> {
    let invalid = || Some(failure(Value::Null, -32600, "Invalid Request"));
    if !only(req, &["jsonrpc", "id", "method", "params"]) || req["jsonrpc"] != "2.0" {
        return invalid();
    }
    let Some(method) = req["method"].as_str() else {
        return invalid();
    };
    let id = req.get("id")?.clone(); // id가 없는 알림에는 응답하지 않습니다.
    if !id.is_string() && !id.is_number() {
        return invalid();
    }
    let params = req.get("params");
    // 설정이 없거나 형식이 다르면 None이 되어 모두 차단합니다.
    let disabled = policy(settings)
        .filter(|names| !names.contains(&"wincmux_mode") && !open_tools(names, scope).is_empty());
    let result = match method {
        "initialize" if params.map_or(true, Value::is_object) => json!({
            "protocolVersion": match req["params"]["protocolVersion"].as_str() {
                Some(v @ ("2024-11-05"|"2025-03-26"|"2025-06-18")) => v,
                _ => "2025-11-25"
            },
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "wincmux", "version": env!("CARGO_PKG_VERSION") },
            "instructions": GUIDE
        }),
        "ping" if params.map_or(true, Value::is_object) => json!({}),
        "tools/list" if params.map_or(true, |p| only(p, &["_meta"])) => {
            json!({ "tools": disabled.as_deref().map(|names|entry(names,scope)).into_iter().collect::<Vec<_>>() })
        }
        "tools/call" => {
            let Some(call) = params.filter(|p| only(p, &["name", "arguments", "_meta"])) else {
                return Some(failure(id, -32602, "Invalid params"));
            };
            if call["name"] != "wincmux_mode" {
                return Some(failure(id, -32602, "Unknown tool"));
            }
            let outcome = match disabled.as_deref() {
                Some(names) => run(&call["arguments"], names, pane, scope),
                None => Err("MCP is unavailable"),
            };
            match outcome {
                Ok(Output::StartShell) => return Some(Dispatch::StartShell(id)),
                Ok(Output::Data(value)) => call_result(Ok(value)),
                Err(message) => call_result(Err(message)),
            }
        }
        "initialize" | "ping" | "tools/list" => return Some(failure(id, -32602, "Invalid params")),
        _ => return Some(failure(id, -32601, "Method not found")),
    };
    Some(Dispatch::Message(
        json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    ))
}

fn call_result(result: Result<Value, &str>) -> Value {
    match result {
        Ok(value) => {
            json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value})
        }
        Err(message) => json!({"content":[{"type":"text","text":message}],"isError":true}),
    }
}

pub(super) fn shell_response(id: Value, created: bool) -> Value {
    let result = call_result(if created {
        Ok(json!({"created":true,"agent":"shell"}))
    } else {
        Err("Shell creation was not confirmed. Check the workspace. Do not retry.")
    });
    json!({"jsonrpc":"2.0","id":id,"result":result})
}

fn failure(id: Value, code: i32, message: &str) -> Dispatch {
    Dispatch::Message(
        json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
    )
}

fn only(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|map| map.keys().all(|key| keys.contains(&key.as_str())))
}

fn policy(settings: &Value) -> Option<Vec<&str>> {
    if settings.get("enabled") != Some(&Value::Bool(true)) {
        return None;
    }
    settings
        .get("disabled")?
        .as_array()?
        .iter()
        .map(Value::as_str)
        .collect()
}

fn open_tools(disabled: &[&str], scope: Scope) -> Vec<&'static Tool> {
    TOOLS
        .iter()
        .filter(|t| t.1 != START || matches!(scope.shell, ShellAccess::Once))
        .filter(|t| !disabled.contains(&t.0) && !disabled.contains(&t.1))
        .collect()
}

pub(super) fn start_enabled(settings: &Value) -> bool {
    policy(settings).is_some_and(|names| {
        !["wincmux_mode", "terminals", START]
            .iter()
            .any(|name| names.contains(name))
    })
}

fn entry(disabled: &[&str], scope: Scope) -> Value {
    let mut groups: Vec<&str> = open_tools(disabled, scope).iter().map(|t| t.0).collect();
    groups.dedup();
    json!({
        "name": "wincmux_mode",
        "description": GUIDE,
        "inputSchema": {
            "type": "object",
            "properties": {
                "mode": { "type": "string", "enum": ["groups", "tools", "describe", "run", "refresh", "guide"] },
                "group": { "type": "string", "enum": groups },
                "tool": { "type": "string" },
                "arguments": { "type": "object", "maxProperties": 0 }
            },
            "required": ["mode"],
            "additionalProperties": false
        },
        "annotations": { "readOnlyHint": !matches!(scope.shell,ShellAccess::Once) }
    })
}

fn run(args: &Value, disabled: &[&str], pane: &str, scope: Scope) -> Result<Output, &'static str> {
    let data = |v| Ok(Output::Data(v));
    let mode = args["mode"].as_str().ok_or("Invalid mode")?;
    let fields: &[&str] = match mode {
        "groups" | "refresh" | "guide" => &["mode", "arguments"],
        "tools" => &["mode", "group", "arguments"],
        "describe" | "run" => &["mode", "group", "tool", "arguments"],
        _ => return Err("Invalid mode"),
    };
    let empty = |a: &Value| a.as_object().is_some_and(|map| map.is_empty());
    if !only(args, fields) || !args.get("arguments").map_or(true, empty) {
        return Err("Invalid arguments");
    }
    let open = open_tools(disabled, scope);
    if mode == "guide" {
        return data(json!({ "instructions": GUIDE }));
    }
    if mode == "groups" || mode == "refresh" {
        let groups: Vec<Value> = ["system", "terminals"].iter().filter_map(|&group| {
            let count = open.iter().filter(|t| t.0 == group).count();
            (count > 0).then(|| json!({ "group": group, "enabled": true, "count": count, "available": count }))
        }).collect();
        return data(json!({ "groups": groups }));
    }
    let group = args["group"].as_str().ok_or("Group is unavailable")?;
    let members: Vec<&Tool> = open.iter().copied().filter(|t| t.0 == group).collect();
    let first = members.first().ok_or("Group is unavailable")?;
    if mode == "tools" {
        let list: Vec<Value> = members.iter().map(|t| json!({
            "name": t.1, "group": t.0, "description": t.2, "enabled": true, "read_only": t.1!=START
        })).collect();
        return data(json!({ "group": first.0, "tools": list }));
    }
    let wanted = args["tool"].as_str().ok_or("Tool is unavailable")?;
    let found = members
        .iter()
        .copied()
        .find(|t| t.1 == wanted || t.1.strip_prefix("wincmux_") == Some(wanted))
        .ok_or("Tool is unavailable")?;
    if mode == "describe" {
        return data(doc(found));
    }
    let terminal =
        json!({ "pane": pane, "ssh": scope.ssh, "docker":scope.docker,"connected": true });
    data(match found.1 {
        START => return Ok(Output::StartShell),
        "wincmux_status" => {
            let mut info = json!({"pane":pane,"ssh":scope.ssh,"docker":scope.docker,"connected":true,"agent":scope.agent,"read_only":!open.iter().any(|t|t.1==START),"scope":"current_pane","available_tools":open.len()});
            match scope.shell {
                ShellAccess::Created => info["shell_start"] = json!("created"),
                ShellAccess::Spent => info["shell_start"] = json!("unconfirmed"),
                _ => {}
            }
            info
        }
        "wincmux_help" => json!({ "tools": open.iter().copied().map(doc).collect::<Vec<_>>() }),
        "wincmux_list_terminals" => json!({ "terminals": [terminal] }),
        _ => return Err("Tool is unavailable"),
    })
}

fn doc(tool: &Tool) -> Value {
    json!({
        "name": tool.1, "group": tool.0, "description": tool.2, "read_only":tool.1!=START,
        "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        "example": { "name": "wincmux_mode",
            "arguments": { "mode": "run", "group": tool.0, "tool": tool.1, "arguments": {} } }
    })
}

#[cfg(test)]
mod tests {
    fn message(d: super::Dispatch) -> Value {
        match d {
            super::Dispatch::Message(v) => v,
            _ => panic!("unexpected write"),
        }
    }
    fn respond(req: &Value, settings: &Value, pane: &str) -> Option<Value> {
        super::respond(
            req,
            settings,
            pane,
            super::Scope {
                shell: super::ShellAccess::ReadOnly,
                ssh: true,
                docker: false,
                agent: "claude",
            },
        )
        .map(message)
    }
    use serde_json::{json, Value};

    const PANE: &str = "987654321";

    fn enabled(disabled: &[&str]) -> Value {
        json!({ "enabled": true, "disabled": disabled })
    }

    fn call(name: &str, arguments: Value) -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        })
    }

    fn run(arguments: Value) -> Value {
        call(
            "wincmux_mode",
            json!({
                "mode": "run",
                "group": "terminals",
                "tool": "list_terminals",
                "arguments": arguments
            }),
        )
    }

    fn assert_rejected(req: &Value, settings: &Value) {
        let res = respond(req, settings, PANE).expect("거부 응답이 있어야 함");
        assert!(
            res.get("error").is_some_and(|e| !e.is_null())
                || res["result"]["isError"] == json!(true),
            "거부되지 않음: req={req}, settings={settings}, res={res}"
        );
    }

    #[test]
    fn disabled_tools_are_hidden_from_discovery_and_cannot_be_called() {
        let policy = enabled(&["terminals"]);
        for args in [
            json!({"mode":"groups"}),
            json!({"mode":"refresh"}),
            json!({"mode":"run","group":"system","tool":"help"}),
        ] {
            let res = respond(&call("wincmux_mode", args), &policy, PANE).unwrap();
            assert!(res["result"]["structuredContent"].is_object());
            assert!(!res.to_string().contains("terminals"));
        }
        for args in [
            json!({"mode":"describe","group":"terminals","tool":"list_terminals"}),
            json!({"mode":"tools","group":"terminals"}),
            json!({"mode":"run","group":"system","tool":"list_terminals"}),
        ] {
            assert_rejected(&call("wincmux_mode", args), &policy);
        }
    }

    #[test]
    fn shell_start_requires_both_consent_and_live_policy() {
        use super::{Dispatch, Scope, ShellAccess};
        let scope = Scope {
            shell: ShellAccess::Once,
            ssh: true,
            docker: true,
            agent: "codex",
        };
        let request = |arguments| {
            call(
                "wincmux_mode",
                json!({"mode":"run","group":"terminals","tool":"start_terminal","arguments":arguments}),
            )
        };
        let req = request(json!({}));
        assert_rejected(&req, &enabled(&[]));
        assert!(matches!(
            super::respond(&req, &enabled(&[]), PANE, scope),
            Some(Dispatch::StartShell(_))
        ));
        for disabled in ["wincmux_mode", "terminals", "wincmux_start_terminal"] {
            let policy = enabled(&[disabled]);
            assert!(!super::start_enabled(&policy));
            assert_eq!(
                message(super::respond(&req, &policy, PANE, scope).unwrap())["result"]["isError"],
                true
            );
        }
        for args in [
            json!({"text":"bad"}),
            json!({"path":"/"}),
            json!({"session_id":"other"}),
        ] {
            assert_eq!(
                message(super::respond(&request(args), &enabled(&[]), PANE, scope).unwrap())
                    ["result"]["isError"],
                true
            );
        }
        for shell in [ShellAccess::Created, ShellAccess::Spent] {
            assert_eq!(
                message(
                    super::respond(&req, &enabled(&[]), PANE, Scope { shell, ..scope }).unwrap()
                )["result"]["isError"],
                true
            );
        }
    }

    #[test]
    fn tools_list_exposes_only_wincmux_mode() {
        let req = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} });
        let res = respond(&req, &enabled(&[]), PANE).expect("tools/list 응답");
        let tools = res["result"]["tools"].as_array().expect("tools 배열");
        assert_eq!(res["id"], json!(2));
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], json!("wincmux_mode"));
    }

    #[test]
    fn status_reports_only_active_environment_and_enabled_count() {
        for (ssh, docker) in [(true, false), (true, true), (false, true)] {
            let scope = super::Scope {
                shell: super::ShellAccess::ReadOnly,
                ssh,
                docker,
                agent: "codex",
            };
            let req = call(
                "wincmux_mode",
                json!({"mode":"run","group":"system","tool":"status"}),
            );
            let result = super::respond(&req, &enabled(&["terminals"]), PANE, scope)
                .map(message)
                .unwrap();
            assert_eq!(
                result["result"]["structuredContent"],
                json!({"ssh":ssh,"docker":docker,"agent":"codex","pane":PANE,"scope":"current_pane","connected":true,"read_only":true,"available_tools":2})
            );
            assert_rejected(&req, &enabled(&["wincmux_status"]));
        }
    }

    #[test]
    fn list_terminals_returns_pane_alias() {
        let res = respond(&run(json!({})), &enabled(&[]), PANE).expect("run 응답");
        assert!(res.get("error").map_or(true, Value::is_null), "{res}");
        assert_ne!(res["result"]["isError"], json!(true), "{res}");
        let alias = &res["result"]["structuredContent"]["terminals"][0]["pane"];
        assert!(
            alias.as_str().is_some_and(|s| !s.is_empty()) || alias.is_number(),
            "pane 가명 없음: {res}"
        );
        assert_eq!(alias, PANE);
    }

    #[test]
    fn direct_tool_names_are_rejected() {
        for name in ["list_terminals", "wincmux_list_terminals"] {
            assert_rejected(&call(name, json!({})), &enabled(&[]));
        }
    }

    #[test]
    fn disabled_group_or_tool_is_rejected() {
        for disabled in ["terminals", "wincmux_list_terminals"] {
            assert_rejected(&run(json!({})), &enabled(&[disabled]));
        }
    }

    #[test]
    fn scope_escape_and_missing_settings_are_rejected() {
        for arguments in [json!({ "scope": "all" }), json!({ "session_id": 123456 })] {
            assert_rejected(&run(arguments), &enabled(&[]));
        }
        for settings in [
            Value::Null,
            json!({}),
            json!({"enabled":true}),
            json!({"enabled":false,"disabled":[]}),
            json!({"enabled":true,"disabled":[null]}),
        ] {
            assert_rejected(&run(json!({})), &settings);
        }
    }
}
