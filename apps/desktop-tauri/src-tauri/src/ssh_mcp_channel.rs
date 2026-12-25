use crate::{
    remote::Remote,
    remote_agent::Launch,
    ssh_mcp::{respond, shell_response, start_enabled, Dispatch, Scope, ShellAccess},
    ssh_terminal::{quote, require_container, WorkspaceHost},
};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::{
    sync::{oneshot, watch},
    time::timeout,
};

use uuid::Uuid;

type Pending = Arc<std::sync::Mutex<Option<(String, oneshot::Sender<()>)>>>;

pub(super) struct ShellTicket {
    complete: oneshot::Sender<()>,
    active: watch::Receiver<bool>,
    reset: watch::Receiver<()>,
}
impl ShellTicket {
    pub fn check(&self) -> Result<(), String> {
        if self.complete.is_closed()
            || !*self.active.borrow()
            || self.reset.has_changed().unwrap_or(true)
        {
            return Err("MCP request expired".into());
        }
        Ok(())
    }
    pub fn confirm(self) {
        let _ = self.complete.send(());
    }
}

pub(super) async fn check_policy(core: &Remote) -> Result<(), String> {
    if !start_enabled(&settings(core).await?) {
        return Err("Shell creation disabled".into());
    }
    Ok(())
}

// Both owners (terminal registry and PTY loop) revoke the same grant on drop.
#[derive(Clone)]
pub(super) struct Grant(watch::Sender<bool>, Pending, watch::Receiver<()>);
impl Grant {
    pub fn claim(&self, key: &str) -> Option<ShellTicket> {
        let mut slot = self.1.lock().ok()?;
        if slot.as_ref()?.0 != key {
            return None;
        }
        let ticket = ShellTicket {
            complete: slot.take()?.1,
            active: self.0.subscribe(),
            reset: self.2.clone(),
        };
        ticket.check().ok()?;
        Some(ticket)
    }
}
impl Drop for Grant {
    fn drop(&mut self) {
        self.0.send_replace(false);
    }
}

pub(super) struct Session {
    pub grant: Grant,
    pub arguments: String,
}

async fn settings(core: &Remote) -> Result<Value, String> {
    let policy = timeout(
        Duration::from_secs(3),
        core.rpc("mcp.settings.get", json!({})),
    )
    .await
    .map_err(|_| "MCP settings timeout")??;
    if policy["enabled"] != true || !policy["disabled"].is_array() {
        return Err("Enable MCP in WinCMux first.".into());
    }
    Ok(policy)
}

fn launch_options(launch: Launch, path: &str, name: &str) -> Result<String, String> {
    let source = include_str!("ssh_mcp_client.py").replace("\r\n", "\n");
    let args = json!(["-I", "-S", "-u", "-c", source, path]);
    match launch {
        Launch::Claude => {
            let config = json!({"mcpServers":{(name):{"command":"python3","args":args}}});
            Ok(format!("--mcp-config {}", quote(&config.to_string())))
        }
        Launch::Codex => {
            // JSON strings and string arrays are also TOML values for this ASCII client.
            let prefix = format!("mcp_servers.{name}");
            let cmd = quote(&format!(r#"{prefix}.command="python3""#));
            let argv = quote(&format!("{prefix}.args={args}"));
            Ok(format!("-c {cmd} -c {argv}"))
        }
        _ => Err("Unsupported SSH MCP agent.".into()),
    }
}

fn relay_command(container: Option<&str>, relay: &str) -> Result<String, String> {
    let prefix = match container {
        None => String::new(),
        Some(_) => format!("docker exec -i {} ", require_container(container)?),
    };
    Ok(format!("exec {prefix}python3 -I -S -u -c {}", quote(relay)))
}

pub(super) async fn open(
    launch: Launch,
    allow_shell: bool,
    host: &WorkspaceHost,
    container: Option<&str>,
    core: Arc<Remote>,
    stream: tauri::ipc::Channel<Value>,
) -> Result<Session, String> {
    let mut reset = core.ssh_mcp_reset.subscribe();
    settings(&core).await?;
    let relay = include_str!("ssh_mcp_relay.py").replace("\r\n", "\n");
    let mut scope = Scope {
        shell: if allow_shell {
            ShellAccess::Once
        } else {
            ShellAccess::ReadOnly
        },
        ssh: matches!(host, WorkspaceHost::Ssh(_)),
        docker: container.is_some(),
        agent: launch.program().ok_or("Missing agent")?,
    };
    let (mut reader, mut writer, child): (
        Box<dyn AsyncRead + Send + Unpin>,
        Box<dyn AsyncWrite + Send + Unpin>,
        Option<tokio::process::Child>,
    ) = match host {
        WorkspaceHost::Ssh(handle) => {
            let channel = handle
                .channel_open_session()
                .await
                .map_err(|e| e.to_string())?;
            channel
                .exec(true, relay_command(container, &relay)?)
                .await
                .map_err(|e| e.to_string())?;
            let (input, output) = tokio::io::split(channel.into_stream());
            (Box::new(input), Box::new(output), None)
        }
        WorkspaceHost::Docker(docker) => {
            let mut child = docker.mcp_relay(container, &relay)?;
            (
                Box::new(child.stdout.take().ok_or("Missing relay output")?),
                Box::new(child.stdin.take().ok_or("Missing relay input")?),
                Some(child),
            )
        }
    };
    let mut ready = Vec::new();
    let unavailable = "MCP requires Linux and Python 3.8+ in the selected environment.";
    let mut buf = [0u8; 4096];
    loop {
        let n = reader.read(&mut buf).await.map_err(|_| unavailable)?;
        if n == 0 || ready.len() + n > 128 {
            return Err(unavailable.into());
        }
        ready.extend_from_slice(&buf[..n]);
        if ready.ends_with(b"\n") {
            break;
        }
    }
    let line = std::str::from_utf8(&ready)
        .map_err(|_| unavailable)?
        .trim_end();
    let (path, token) = line
        .strip_prefix("READY ")
        .and_then(|s| s.split_once(' '))
        .ok_or(unavailable)?;
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(unavailable.into());
    }
    let suffix = path
        .strip_prefix("/tmp/wcm-")
        .and_then(|p| p.strip_suffix("/s"))
        .ok_or(unavailable)?;
    if suffix.is_empty()
        || !suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(unavailable.into());
    }
    let token = token.to_owned();
    let pane = Uuid::new_v4().simple().to_string();
    let name = format!("wincmux-session-{}", &pane[..12]);
    let arguments = launch_options(launch, path, &name)?;
    let (tx, mut rx) = watch::channel(true);
    let pending: Pending = Arc::default();
    let grant = Grant(tx, pending.clone(), reset.clone());
    tokio::spawn(async move {
        let active = rx.clone();
        let work = async {
            let mut heartbeat = tokio::time::interval(Duration::from_secs(1));
            heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut authenticated = false;
            let mut discovered = false;
            let mut line = Vec::new();
            loop {
                tokio::select! {
                    _=heartbeat.tick()=>{
                        writer.write_all(b"\n").await.map_err(|_|())?;
                    }
                    read=reader.read(&mut buf)=>{
                            let n=read.map_err(|_|())?;
                            if n==0{return Ok::<(),()>(())}
                            for &byte in &buf[..n]{
                                if byte!=b'\n'{
                                    if line.len()>=16384{return Err(())}
                                    line.push(byte);continue
                                }
                                if !authenticated{
                                    if line!=token.as_bytes(){return Err(())}
                                    authenticated=true;
                                    line.clear();
                                    continue
                                }
                                let req:Value=serde_json::from_slice(&line).map_err(|_|())?;
                                line.clear();
                                if req.get("id").is_none(){continue}
                                let query=settings(&core);
                                tokio::pin!(query);
                                let policy=loop {
                                    tokio::select!{
                                        p=&mut query=>break p.map_err(|_|())?,
                                        _=heartbeat.tick()=>writer.write_all(b"\n").await.map_err(|_|())?,
                                    }
                                };
                                if !*active.borrow(){ return Ok(()); }
                                if let Some(dispatch)=respond(&req,&policy,&pane,scope){
                                    let response=match dispatch {
                                        Dispatch::Message(response)=>response,
                                        Dispatch::StartShell(id)=>{
                                            // Consume before notifying the UI. Even a lost acknowledgement must not launch twice.
                                            scope.shell=ShellAccess::Spent;
                                            let key=Uuid::new_v4().to_string();
                                            let (complete,ack)=oneshot::channel();
                                            *pending.lock().map_err(|_|())?=Some((key.clone(),complete));
                                            stream.send(json!({"ssh_mcp":"start_shell","request":key})).map_err(|_|())?;
                                            let wait=timeout(Duration::from_secs(12),ack);
                                            tokio::pin!(wait);
                                            let created=loop{
                                                tokio::select! {
                                                    res=&mut wait=>break matches!(res,Ok(Ok(()))),
                                                    _=heartbeat.tick()=>writer.write_all(b"\n").await.map_err(|_|())?,
                                                }
                                            };
                                            pending.lock().map_err(|_|())?.take();
                                            if created {scope.shell=ShellAccess::Created;}
                                            shell_response(id,created)
                                        }
                                    };
                                    let mut bytes=serde_json::to_vec(&response).map_err(|_|())?;
                                    if bytes.len()>16384{return Err(())}
                                    bytes.push(b'\n');
                                    writer.write_all(&bytes).await.map_err(|_|())?;
                                    if !discovered && req["method"]=="tools/list" && response["result"]["tools"][0]["name"]=="wincmux_mode" {
                                        discovered=true;
                                        let _=stream.send(json!({"ssh_mcp":"connected"}));
                                    }
                                }
                            }
                        }
                }
            }
        };
        tokio::select! {biased; _=rx.changed()=>{}, _=reset.changed()=>{}, _=work=>{}}
        let _ = stream.send(json!({"ssh_mcp":"closed"}));
        let _ = timeout(Duration::from_secs(1), writer.shutdown()).await;
        drop(writer);
        if let Some(mut child) = child {
            let _ = timeout(Duration::from_secs(2), child.wait()).await;
        }
    });
    Ok(Session { grant, arguments })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_ticket_is_bound_to_its_request_and_expires_on_revoke_reset_or_timeout() {
        for reason in ["revoke", "reset", "timeout"] {
            let (tx, _rx) = watch::channel(true);
            let (reset, version) = watch::channel(());
            let (done, ack) = oneshot::channel();
            let pending = Arc::new(std::sync::Mutex::new(Some(("request".to_owned(), done))));
            let grant = Grant(tx, pending, version);
            assert!(grant.claim("wrong").is_none());
            let ticket = grant.claim("request").unwrap();
            assert!(grant.claim("request").is_none());
            assert!(ticket.check().is_ok());
            match reason {
                "reset" => reset.send_replace(()),
                "timeout" => drop(ack),
                _ => drop(grant),
            }
            assert!(ticket.check().is_err());
        }
    }

    #[test]
    fn relay_uses_the_selected_container_without_a_tty() {
        let id = "a".repeat(64);
        assert!(relay_command(Some(&id), "code")
            .unwrap()
            .starts_with(&format!("exec docker exec -i {id} python3 ")));
        assert!(relay_command(Some("web;id"), "code").is_err());
        assert!(relay_command(None, "code")
            .unwrap()
            .starts_with("exec python3 "));
    }

    #[test]
    fn temporary_options_are_single_use_and_quoted() {
        let path = "/tmp/wcm-test/s";
        let key = "wincmux-session-example";
        let args = launch_options(Launch::Codex, path, key).unwrap();
        let unquoted = args.replace("'\"'\"'", "\0");
        let parts: Vec<String> = unquoted.split('\'').map(|s| s.replace('\0', "'")).collect();
        assert_eq!(parts.len(), 5);
        assert_eq!(
            parts[1],
            r#"mcp_servers.wincmux-session-example.command="python3""#
        );
        let raw = parts[3]
            .strip_prefix("mcp_servers.wincmux-session-example.args=")
            .unwrap();
        assert!(!raw.contains(['\r', '\n']));
        let argv: Vec<String> = serde_json::from_str(raw).unwrap();
        assert_eq!(&argv[..4], ["-I", "-S", "-u", "-c"]);
        assert_eq!(argv[5], path);
        let script = Launch::Codex.ssh_mcp("/tmp/project a", &args);
        assert!(script.contains("--no-daemon") && script.contains("login status"));
        assert!(!Launch::Codex.command("/tmp/project a", false).contains(key));
        let claude = launch_options(Launch::Claude, path, key).unwrap();
        assert!(claude.starts_with("--mcp-config ") && claude.contains(key));
        for unsupported in [Launch::Shell, Launch::Gemini, Launch::Cursor] {
            assert!(launch_options(unsupported, path, key).is_err());
        }
    }
}
