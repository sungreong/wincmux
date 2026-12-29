use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, RwLock,
    },
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Emitter};
use wincmux_runtime::{client::Connection, terminal::hidden_command};

type Streams = HashMap<String, (Value, Channel<Vec<Value>>)>;
pub struct Remote {
    connection: RwLock<Option<Arc<Connection>>>,
    streams: Mutex<Streams>,
    pub activation: Mutex<Option<Value>>,
    app: AppHandle,
    root: PathBuf,
    pipe: String,
    hidden: bool,
    instance: Mutex<String>,
    client_id: Mutex<String>,
    pending_history: AtomicBool,
    pub(super) ssh_mcp_reset: tokio::sync::watch::Sender<()>,
}
impl Remote {
    pub async fn new(
        app: AppHandle,
        root: PathBuf,
        pipe: String,
        hidden: bool,
    ) -> Result<Arc<Self>, String> {
        let remote = Arc::new(Self {
            connection: RwLock::new(None),
            streams: Mutex::default(),
            activation: Mutex::default(),
            app,
            root,
            pipe,
            hidden,
            instance: Mutex::default(),
            client_id: Mutex::default(),
            pending_history: AtomicBool::new(true),
            ssh_mcp_reset: tokio::sync::watch::channel(()).0,
        });
        remote.connect(true).await?;
        let weak = Arc::downgrade(&remote);
        tauri::async_runtime::spawn(async move {
            let mut delay = Duration::from_millis(250);
            loop {
                tokio::time::sleep(delay).await;
                let Some(r) = weak.upgrade() else {
                    break;
                };
                if r.connected() {
                    delay = Duration::from_millis(250);
                    r.flush_history().await;
                    continue;
                }
                let _ = r
                    .app
                    .emit("wincmux-core-status", json!({"status":"respawning"}));
                match r.connect(true).await {
                    Ok(()) => delay = Duration::from_millis(250),
                    Err(e) => {
                        let _ = r
                            .app
                            .emit("wincmux-core-status", json!({"status":"dead","error":e}));
                        delay = (delay * 2).min(Duration::from_secs(5));
                    }
                }
            }
        });
        Ok(remote)
    }

    pub fn queue_input_history(&self, input: &Value) -> Result<(), String> {
        spool_history(&self.root.join("input-history-outbox"), input)
            .map_err(|err| err.to_string())?;
        self.pending_history.store(true, Ordering::Release);
        Ok(())
    }

    async fn flush_history(&self) {
        if !self.pending_history.swap(false, Ordering::AcqRel) {
            return;
        }
        let pending = flush_input_history(
            &self.root.join("input-history-outbox"),
            |input| async move {
                matches!(
                    tokio::time::timeout(
                        Duration::from_secs(2),
                        self.rpc("input_history.record", input)
                    )
                    .await,
                    Ok(Ok(_))
                )
            },
        )
        .await;
        if pending {
            self.pending_history.store(true, Ordering::Release);
        }
    }
    fn connected(&self) -> bool {
        self.connection
            .read()
            .unwrap()
            .as_ref()
            .is_some_and(|c| c.alive.load(Ordering::Acquire))
    }
    async fn connect(self: &Arc<Self>, start: bool) -> Result<(), String> {
        let weak = Arc::downgrade(self);
        let event: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |e| {
            if let Some(r) = weak.upgrade() {
                r.event(e);
            }
        });
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        let mut launched = false;
        let c = loop {
            match Connection::connect(&self.pipe, event.clone()).await {
                Ok(c) => break c,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && start && !launched => {
                    let current = std::env::current_exe().map_err(|e| e.to_string())?;
                    let exe = current.with_file_name("wincmux-core.exe");
                    if !exe.is_file() {
                        return Err(format!("missing background core: {}", exe.display()));
                    }
                    let mut cmd = hidden_command(&exe.to_string_lossy());
                    cmd.args([
                        "--data-dir",
                        &self.root.to_string_lossy(),
                        "--pipe",
                        &self.pipe,
                        "--ui-exe",
                        &current.to_string_lossy(),
                    ]);
                    if self.hidden {
                        cmd.arg("--no-tray");
                    }
                    cmd.spawn().map_err(|e| e.to_string())?;
                    launched = true;
                }
                Err(e)
                    if (e.kind() == std::io::ErrorKind::NotFound && launched)
                        || e.raw_os_error() == Some(231) => {}
                Err(e) => return Err(format!("cannot connect to core: {e}")),
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("core did not become ready within 10 seconds".into());
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        };
        let info = c.request("runtime.info", json!({})).await?;
        if info["protocol_version"] != 1 || info["version"] != env!("CARGO_PKG_VERSION") {
            return Err(
                "core version mismatch; finish running terminals and restart WinCMux".into(),
            );
        }
        let client_id = format!("ui-{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let expected = self
            .root
            .canonicalize()
            .map_err(|e| format!("data directory mismatch: {e}"))?
            .to_string_lossy()
            .to_lowercase();
        if info["data_directory"]
            .as_str()
            .map(str::to_lowercase)
            .as_deref()
            != Some(expected.as_str())
        {
            return Err("named pipe belongs to a different WinCMux data directory; check the pipe configuration".into());
        }
        let attached = c
            .request("client.attach", json!({"client_id":client_id}))
            .await?;
        crate::performance::CORE_PID.store(
            info["pid"].as_u64().unwrap_or_default() as u32,
            std::sync::atomic::Ordering::Relaxed,
        );
        *self.client_id.lock().unwrap() = client_id;
        if attached["activation"].is_object() {
            *self.activation.lock().unwrap() = Some(attached["activation"].clone());
        }
        c.request(
            "session.stream.subscribe",
            json!({"topics":["session","notify"],"output_mode":"ready"}),
        )
        .await?;
        let old = std::mem::replace(
            &mut *self.instance.lock().unwrap(),
            info["instance_id"].as_str().unwrap_or_default().into(),
        );
        *self.connection.write().unwrap() = Some(c);
        let _=self.app.emit("wincmux-core-status",json!({"status":"ready","new_runtime":!old.is_empty()&&old!=info["instance_id"].as_str().unwrap_or_default()}));
        Ok(())
    }
    fn event(&self, event: Value) {
        match event["method"].as_str().unwrap_or("") {
            "mcp.settings.changed" => {
                if event["params"]["enabled"] != true {
                    self.ssh_mcp_reset.send_replace(());
                }
            }
            "runtime.disconnected" => {
                self.ssh_mcp_reset.send_replace(());
                let _ = self.app.emit(
                    "wincmux-core-status",
                    json!({"status":"dead","error":"코어 연결 끊김"}),
                );
            }
            "runtime.stopping" => {
                self.app.exit(0);
            }
            "runtime.activation" => {
                *self.activation.lock().unwrap() = Some(event["params"].clone());
                let _ = self.app.emit("wincmux-notification-open", &event["params"]);
            }
            "notify.read_changed" => {
                if let Some(id) = event["params"]["notification_id"].as_str() {
                    crate::toast::dismiss(&self.app, &json!({"ids":[id]}));
                }
                let _ = self.app.emit("wincmux-notify", event);
            }
            "notify.created" | "notify.reminders_changed" | "notify.history_changed" => {
                let _ = self.app.emit("wincmux-notify", event);
            }
            _ => {
                crate::focus::session_event(&self.app, &event);
                let p = &event["params"];
                self.streams.lock().unwrap().retain(|_, (f, ch)| {
                    if f["workspace_id"]
                        .as_str()
                        .is_some_and(|id| p["workspace_id"] != id)
                        || f["session_id"]
                            .as_str()
                            .is_some_and(|id| p["session_id"] != id)
                    {
                        return true;
                    }
                    ch.send(vec![event.clone()]).is_ok()
                });
            }
        }
    }
    pub async fn open_notification(&self, id: &str) -> Result<Value, String> {
        let result = self
            .rpc("notify.get", json!({"notification_id":id}))
            .await?;
        if !result["notification"].is_object() {
            return Err("notification no longer exists".into());
        }
        self.rpc(
            "runtime.activate",
            json!({"notification_id":id,"notification":result["notification"]}),
        )
        .await
    }
    pub async fn context(&self, p: Value) -> Result<Value, String> {
        let id = self.client_id.lock().unwrap().clone();
        self.rpc("client.context", json!({"client_id":id,"context":p}))
            .await
    }
    pub async fn rpc(&self, method: &str, p: Value) -> Result<Value, String> {
        let c = self
            .connection
            .read()
            .unwrap()
            .clone()
            .ok_or("코어 연결 끊김")?;
        c.request(method, p).await
    }
    pub fn subscribe(&self, filter: Value, channel: Channel<Vec<Value>>) -> Value {
        let id = uuid::Uuid::new_v4().to_string();
        self.streams
            .lock()
            .unwrap()
            .insert(id.clone(), (filter, channel));
        json!({"subscription_id":id})
    }
    pub fn unsubscribe(&self, id: &str) {
        self.streams.lock().unwrap().remove(id);
    }
}

fn spool_history(directory: &std::path::Path, input: &Value) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    let name = uuid::Uuid::new_v4().to_string();
    let staging = directory.join(format!("{name}.tmp"));
    let write = std::fs::write(&staging, serde_json::to_vec(input)?)
        .and_then(|()| std::fs::rename(&staging, directory.join(format!("{name}.json"))));
    if write.is_err() {
        let _ = std::fs::remove_file(staging);
    }
    write
}

async fn flush_input_history<F: std::future::Future<Output = bool>>(
    directory: &std::path::Path,
    send: impl Fn(Value) -> F,
) -> bool {
    let files = match std::fs::read_dir(directory) {
        Ok(files) => files,
        Err(err) => return err.kind() != std::io::ErrorKind::NotFound,
    };
    let mut delivered = 0;
    for file in files
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
    {
        let path = file.path();
        let Ok(bytes) = std::fs::read(&path) else {
            return true;
        };
        let Ok(input) = serde_json::from_slice(&bytes) else {
            continue;
        };
        if !send(input).await || std::fs::remove_file(path).is_err() {
            return true;
        }
        delivered += 1;
        if delivered == 32 {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod input_history_tests {
    use super::*;

    #[tokio::test]
    async fn pending_input_survives_failed_delivery_and_reopening_outbox() {
        let root =
            std::env::temp_dir().join(format!("wincmux-history-outbox-{}", uuid::Uuid::new_v4()));
        let payload = json!({"event_id":"submission","prompt":"안녕"});
        spool_history(&root, &payload).unwrap();
        assert!(flush_input_history(&root, |_| std::future::ready(false)).await);
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
        assert!(
            !flush_input_history(&root, |input| {
                assert_eq!(input, payload);
                std::future::ready(true)
            })
            .await
        );
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        std::fs::remove_dir(&root).unwrap();
    }
}
