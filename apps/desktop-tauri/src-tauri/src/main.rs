#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assets;
mod codegraph;
mod custom_usage;
mod data_viewer;
mod desktop;
mod download_destination;
mod git_clone;
mod local_docker;
mod mcp_images;
mod mcp_skills;
mod performance;
mod remote;
mod remote_agent;
mod remote_conversations;
mod remote_hooks;
mod ssh_auth;
mod ssh_config;
mod ssh_credentials;
mod ssh_mcp;
mod ssh_mcp_channel;
mod ssh_terminal;
mod ssh_viewer;
mod ssh_window;
mod toast;
mod voice_model;
mod web_preview;
mod workspace_images;
mod workspace_skills;
mod workspace_viewer;
use desktop::Desktop;
use remote::Remote;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
mod floating_input;
mod focus;
mod focus_edit;
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use wincmux_runtime::{core, store, terminal};

const DEFAULT_PIPE: &str = r"\\.\pipe\wincmux-tauri-rpc";
static CLOSE_PROMPT_OPEN: AtomicBool = AtomicBool::new(false);
const FULL_EXIT_LABEL: &str = "완전히 종료";
const CLOSE_WINDOW_LABEL: &str = "창만 닫기";

#[derive(Debug, PartialEq, Eq)]
enum CloseChoice {
    FullExit,
    CloseWindow,
    Cancel,
}

fn close_choice(result: MessageDialogResult) -> CloseChoice {
    match result {
        MessageDialogResult::Yes => CloseChoice::FullExit,
        MessageDialogResult::No => CloseChoice::CloseWindow,
        MessageDialogResult::Custom(label) if label == FULL_EXIT_LABEL => CloseChoice::FullExit,
        MessageDialogResult::Custom(label) if label == CLOSE_WINDOW_LABEL => {
            CloseChoice::CloseWindow
        }
        _ => CloseChoice::Cancel,
    }
}

fn prompt_close(window: &tauri::Window) {
    if CLOSE_PROMPT_OPEN.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = window.app_handle().clone();
    app.dialog()
        .message("완전히 종료하면 실행 중인 모든 터미널과 하위 작업이 종료됩니다. 창만 닫으면 작업은 백그라운드에서 계속 실행됩니다.")
        .title("WinCMux 종료")
        .parent(window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            FULL_EXIT_LABEL.into(), CLOSE_WINDOW_LABEL.into(), "취소".into(),
        ))
        .show_with_result(move |result| match close_choice(result) {
            CloseChoice::CloseWindow => {
                CLOSE_PROMPT_OPEN.store(false, Ordering::Release);
                app.exit(0);
            }
            CloseChoice::FullExit => {
                let remote = app.try_state::<Arc<Remote>>().map(|state| Arc::clone(state.inner()));
                let Some(remote) = remote else {
                    CLOSE_PROMPT_OPEN.store(false, Ordering::Release);
                    return;
                };
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = remote.rpc("runtime.shutdown_all", json!({"confirmed":true})).await {
                        CLOSE_PROMPT_OPEN.store(false, Ordering::Release);
                        app.dialog().message(error).title("완전히 종료하지 못했습니다").show(|_| {});
                    } else {
                        app.exit(0);
                    }
                });
            }
            CloseChoice::Cancel => CLOSE_PROMPT_OPEN.store(false, Ordering::Release),
        });
}

#[tauri::command]
async fn rpc(
    window: tauri::WebviewWindow,
    remote: State<'_, Arc<Remote>>,
    method: String,
    mut params: Value,
) -> Result<Value, String> {
    if let Some(obj) = params.as_object_mut() {
        obj.remove("window_layout");
    }
    if window.label().starts_with("desk-") && method.starts_with("layout.") {
        let key = window
            .app_handle()
            .state::<focus::Registry>()
            .workspace_key(window.label())?;
        if params["workspace_id"] != key {
            return Err("Workspace changed".into());
        }
        params["window_layout"] = json!(window.label());
    }
    remote.rpc(&method, params).await
}
#[tauri::command]
fn subscribe(remote: State<'_, Arc<Remote>>, filter: Value, stream: Channel<Vec<Value>>) -> Value {
    remote.subscribe(filter, stream)
}
#[tauri::command]
fn unsubscribe(remote: State<'_, Arc<Remote>>, subscription_id: String) -> Value {
    remote.unsubscribe(&subscription_id);
    json!({"ok":true})
}
#[tauri::command]
async fn take_activation(remote: State<'_, Arc<Remote>>) -> Result<Value, String> {
    let activation = remote.activation.lock().unwrap().take();
    if activation.is_some() {
        remote.rpc("client.activation_ack", json!({})).await?;
    }
    Ok(activation.unwrap_or(Value::Null))
}

fn validated_terminal_url(value: &str) -> Result<String, String> {
    if value.len() > 8192 || value.trim() != value || value.chars().any(char::is_control) {
        return Err("올바른 웹 주소가 아닙니다.".into());
    }
    let url = tauri::Url::parse(value).map_err(|_| "올바른 웹 주소가 아닙니다.")?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("HTTP 또는 HTTPS 링크만 열 수 있습니다.".into());
    }
    Ok(url.to_string())
}

#[tauri::command]
fn open_terminal_url(url: String) -> Result<(), String> {
    launch_uri(&validated_terminal_url(&url)?)
}

fn isolate_preview_ipc(
    dispatch: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    move |invoke| {
        if invoke
            .message
            .webview_ref()
            .label()
            .starts_with(focus::PREFIX)
            && !matches!(
                invoke.message.command(),
                "workspace_focus" | "plugin:event|listen" | "plugin:event|unlisten"
            )
        {
            invoke
                .resolver
                .reject("Unavailable in workspace focus windows");
            return true;
        }
        if invoke.message.webview_ref().label() == floating_input::LABEL
            && invoke.message.command() != "input_bridge"
            && invoke.message.command() != "voice_model"
            && !matches!(
                invoke.message.command(),
                "plugin:event|listen" | "plugin:event|unlisten"
            )
        {
            invoke.resolver.reject("Unavailable in the input window");
            return true;
        }
        if invoke
            .message
            .webview_ref()
            .label()
            .starts_with(web_preview::WINDOW_PREFIX)
        {
            invoke
                .resolver
                .reject("IPC is unavailable in web previews.");
            true
        } else {
            dispatch(invoke)
        }
    }
}

fn launch_uri(url: &str) -> Result<(), String> {
    use windows::{
        core::{w, PCWSTR},
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };
    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    let code = result.0 as isize;
    if code <= 32 {
        return Err(format!(
            "링크를 열 수 없습니다. 연결된 앱의 설치 상태를 확인하세요 (Windows 오류 {code})."
        ));
    }
    Ok(())
}

async fn check_desktop_link(scheme: &str, name: &str) -> Result<(), String> {
    use windows::{
        core::HSTRING,
        Foundation::Uri,
        System::{LaunchQuerySupportStatus, LaunchQuerySupportType, Launcher},
    };
    let uri = Uri::CreateUri(&HSTRING::from(format!("{scheme}://"))).map_err(|e| e.to_string())?;
    if let Ok(query) = Launcher::QueryUriSupportAsync(&uri, LaunchQuerySupportType::Uri) {
        match query.await {
            Ok(
                LaunchQuerySupportStatus::AppNotInstalled
                | LaunchQuerySupportStatus::AppUnavailable,
            ) => {
                return Err(format!("{name} 앱을 열 수 없습니다. 앱을 설치하거나 Windows 설정에서 {scheme} 링크 연결을 확인하세요."));
            }
            _ => (),
        }
    }
    Ok(())
}

#[tauri::command]
async fn open_activity_conversation(
    remote: State<'_, Arc<Remote>>,
    workspace_id: String,
    session_id: String,
    provider: String,
    conversation_id: String,
    account_profiles: Value,
) -> Result<(), String> {
    let id = uuid::Uuid::parse_str(&conversation_id)
        .map_err(|_| "대화 ID를 확인할 수 없습니다.")?
        .to_string();
    let agents = remote.rpc("agent.list", json!({})).await?;
    let row = agents["items"]
        .as_array()
        .and_then(|rows| {
            rows.iter().find(|r| {
                r["workspace_id"] == workspace_id
                    && r["session_id"] == session_id
                    && r["work_provider"] == provider
                    && r["conversation_id"] == id
            })
        })
        .ok_or("작업이 변경되었습니다. 활동 목록에서 다시 선택하세요.")?;
    let account_profiles = row
        .get("account_profiles")
        .cloned()
        .unwrap_or(account_profiles);
    if provider == "codex" {
        check_desktop_link("codex", "Codex").await?;
        return launch_uri(&format!("codex://threads/{id}"));
    }
    if provider != "claude" {
        return Err("지원하지 않는 앱입니다.".into());
    }
    check_desktop_link("claude", "Claude Desktop").await?;
    if row["hook"]["active"] == true {
        remote
            .rpc(
                "agent.claude_desktop",
                json!({"workspace_id":workspace_id, "session_id":session_id, "conversation_id":id}),
            )
            .await?;
        return Ok(());
    }
    let resolved = remote.rpc("conversation.resolve", json!({"workspace_id":workspace_id,"provider":provider,"id":id,"include_children":true,"account_profiles":account_profiles})).await?;
    let cwd = resolved["cwd"]
        .as_str()
        .ok_or("대화 폴더를 찾을 수 없습니다.")?
        .to_owned();
    let config = wincmux_runtime::account_profiles::local(&account_profiles)?;
    tauri::async_runtime::spawn_blocking(move || {
        let cli = std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .map(|p| p.join(".local/bin/claude.exe"))
            .into_iter()
            .chain(
                std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                    .filter(|p| p.is_absolute())
                    .map(|p| p.join("claude.exe")),
            )
            .find(|p| p.is_file())
            .ok_or("Claude Code CLI를 설치한 뒤 다시 시도하세요.")?;
        // Claude rejects --desktop when stdin or stdout is redirected.
        let custom = config
            .iter()
            .find(|(key, _)| *key == "CLAUDE_CONFIG_DIR")
            .map(|(_, dir)| dir.to_string_lossy().into_owned())
            .or_else(|| std::env::var("CLAUDE_CONFIG_DIR").ok());
        let env: Vec<_> = custom
            .as_deref()
            .map(|dir| ("CLAUDE_CONFIG_DIR", dir))
            .into_iter()
            .collect();
        let spawned = terminal::Spawned::without_hooks(
            cli.to_str().ok_or("Claude 실행 경로를 확인하세요.")?,
            &["--desktop".into(), "--resume".into(), id],
            std::path::Path::new(&cwd),
            if custom.is_some() {
                wincmux_runtime::account_profiles::inherited_tokens("CLAUDE_CONFIG_DIR")
            } else {
                &[]
            },
            &env,
        )?;
        let terminal = Arc::clone(&spawned.terminal);
        let (send, recv) = std::sync::mpsc::channel();
        spawned.run(
            |_, _| {},
            move |code| {
                let _ = send.send(code);
            },
        );
        match recv.recv_timeout(std::time::Duration::from_secs(45)) {
            Ok(0) => Ok(()),
            Ok(code) => {
                let output = terminal.history.lock().unwrap().text_snapshot();
                let reason = output["lines"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|line| !line.is_empty())
                    .take(4)
                    .collect::<Vec<_>>()
                    .join(" ");
                Err(format!(
                    "Claude Desktop 연결 실패 (종료 코드 {code}) {reason}"
                ))
            }
            Err(_) => {
                terminal.close();
                Err("Claude Desktop 응답 시간이 초과되었습니다.".into())
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn focus_activity_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if hidden_benchmark() {
        return Ok(());
    }
    window
        .unminimize()
        .and_then(|_| window.show())
        .and_then(|_| window.set_focus())
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_action(
    app: AppHandle,
    window: tauri::WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    remote: State<'_, Arc<Remote>>,
    action: String,
    params: Value,
) -> Result<Value, String> {
    if action == "show-context-menu" {
        desktop::terminal_menu(&window, &params).map_err(|err| err.to_string())?;
        return Ok(json!({"ok":true}));
    }
    if action == "forward-input-history-jump" {
        let workspace = params["workspace_id"].as_str().unwrap_or_default();
        let label = if workspace.starts_with("remote:docker:") {
            "docker-workspace"
        } else if workspace.starts_with("remote:ssh:") {
            "ssh-workspace"
        } else {
            return Err("Select a remote workspace.".into());
        };
        app.get_webview_window(label)
            .ok_or("The remote workspace is closed.")?;
        app.emit_to(label, "wincmux-input-history-jump", params)
            .map_err(|error| error.to_string())?;
        return Ok(json!({"ok":true}));
    }
    if action == "focus-input-history-pointer" {
        if window.is_focused().map_err(|error| error.to_string())? {
            let size = window.inner_size().map_err(|error| error.to_string())?;
            let scale = window.scale_factor().map_err(|error| error.to_string())?;
            let x = params["x"].as_f64().unwrap_or(-1.0) * scale;
            let y = params["y"].as_f64().unwrap_or(-1.0) * scale;
            if x >= 0.0 && y >= 0.0 && x < f64::from(size.width) && y < f64::from(size.height) {
                window
                    .set_cursor_position(tauri::PhysicalPosition::new(x, y))
                    .map_err(|error| error.to_string())?;
            }
        }
        return Ok(json!({"ok":true}));
    }
    if action == "custom-agent-usage" {
        return custom_usage::local(params).await;
    }
    if action == "update-active-context" {
        remote.context(params).await?;
        return Ok(json!({"ok":true}));
    }
    if action == "open-remote-alert" {
        let id = params["notification_id"]
            .as_str()
            .ok_or("알림을 선택하세요.")?;
        ssh_window::open_remote_alert(app, &remote, id).await?;
        return Ok(json!({"ok":true}));
    }
    let desktop = Arc::clone(desktop.inner());
    tauri::async_runtime::spawn_blocking(move || {
        desktop
            .action(&app, &action, params)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| err.to_string())?
}

fn notification_argument(args: &[String]) -> Option<String> {
    let index = args.iter().position(|a| a == "--open-notification")?;
    let uri = args
        .get(index + 1)?
        .strip_prefix("wincmux://notification/")?
        .trim_end_matches('/');
    uuid::Uuid::parse_str(uri).ok().map(|id| id.to_string())
}

fn hidden_benchmark() -> bool {
    [
        "WINCMUX_TAURI_DATA_DIR",
        "WINCMUX_TAURI_PIPE",
        "WEBVIEW2_USER_DATA_FOLDER",
    ]
    .into_iter()
    .all(|key| std::env::var_os(key).is_some())
        && std::env::args_os().any(|arg| arg == "--benchmark-hidden")
}

fn main() {
    let hidden_test = hidden_benchmark();
    let context = tauri::generate_context!();
    toast::identify(&context.config().identifier);
    let mut builder = tauri::Builder::default();
    if !hidden_test && !cfg!(debug_assertions) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(id) = notification_argument(&args) {
                if let Some(remote) = app.try_state::<Arc<Remote>>() {
                    let remote = Arc::clone(remote.inner());
                    tauri::async_runtime::spawn(async move {
                        let _ = remote.open_notification(&id).await;
                    });
                }
            }
        }));
    }
    let app = builder
        .manage(focus::Registry::default())
        .manage(floating_input::Bridge::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            let data_dir = match std::env::var_os("WINCMUX_TAURI_DATA_DIR") {
                Some(path) => PathBuf::from(path),
                None => app.path().data_dir()?.join(if cfg!(debug_assertions) {
                    "WinCMux-Tauri-dev"
                } else {
                    "WinCMux-Tauri"
                }),
            };
            let desktop = Desktop::new(data_dir.clone());
            app.manage(ssh_window::WorkspaceWindows::new(data_dir.clone()));
            let pipe = std::env::var("WINCMUX_TAURI_PIPE").unwrap_or_else(|_| {
                if cfg!(debug_assertions) {
                    r"\\.\pipe\wincmux-tauri-rpc-dev".to_owned()
                } else {
                    DEFAULT_PIPE.to_owned()
                }
            });
            let remote = match tauri::async_runtime::block_on(Remote::new(
                handle,
                data_dir,
                pipe.clone(),
                hidden_test,
            )) {
                Ok(remote) => remote,
                Err(error) => {
                    if !hidden_test {
                        app.dialog()
                            .message(&error)
                            .title("WinCMux 시작 오류")
                            .blocking_show();
                    }
                    return Err(std::io::Error::other(error).into());
                }
            };
            if let Some(id) = notification_argument(&std::env::args().collect::<Vec<_>>()) {
                let _ = tauri::async_runtime::block_on(remote.open_notification(&id));
            }
            app.manage(remote);
            app.manage(desktop);
            if let Err(error) = tauri::async_runtime::block_on(async {
                mcp_skills::serve(app.handle().clone(), &pipe)
            }) {
                eprintln!("WinCMux skill MCP server could not start: {error}");
            }
            if let Some(window) = app.get_webview_window("main") {
                desktop::set_taskbar_icon(&window)?;
                if !hidden_test {
                    window.show()?;
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| desktop::menu_event(app, event.id().as_ref()))
        .on_window_event(move |window, event| {
            floating_input::window_event(window, event);
            if focus::on_event(window, event) {
                return;
            }
            if !hidden_test && window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    prompt_close(window);
                }
            }
        })
        .invoke_handler(isolate_preview_ipc(tauri::generate_handler![
            focus::workspace_focus,
            floating_input::input_bridge,
            rpc,
            subscribe,
            unsubscribe,
            desktop_action,
            focus_activity_window,
            open_activity_conversation,
            take_activation,
            open_terminal_url,
            web_preview::open_vite_preview,
            web_preview::vite_preview_status,
            workspace_skills::workspace_skill_action,
            workspace_skills::workspace_skill_center,
            codegraph::codegraph_action,
            ssh_window::open_ssh_workspace,
            ssh_window::open_docker_workspace,
            ssh_window::ssh_workspace,
            ssh_terminal::ssh_pty,
            performance::resource_usage,
            voice_model::voice_model
        ]))
        .build(context)
        .expect("WinCMux startup failed");
    app.run(|_, _| {});
}

#[cfg(test)]
mod activation_tests {
    use super::*;
    #[test]
    fn terminal_links_allow_web_urls_only() {
        assert_eq!(
            validated_terminal_url("http://localhost:9012/path?x=1").unwrap(),
            "http://localhost:9012/path?x=1"
        );
        assert_eq!(
            validated_terminal_url("https://example.com/docs").unwrap(),
            "https://example.com/docs"
        );
        for value in [
            "file:///C:/secret",
            "javascript:alert(1)",
            "ftp://example.com",
            "https://",
            " https://example.com",
            "https://example.com\n",
        ] {
            assert!(validated_terminal_url(value).is_err(), "{value}");
        }
    }
    #[test]
    fn notification_uri_only_accepts_a_notification_uuid() {
        let id = "30ae6541-c5a7-47ab-bc93-354686339f5b";
        assert_eq!(
            notification_argument(&[
                "--open-notification".into(),
                format!("wincmux://notification/{id}")
            ]),
            Some(id.into())
        );
        assert!(
            notification_argument(&["--open-notification".into(), "file:///cmd.exe".into()])
                .is_none()
        );
        assert!(notification_argument(&[
            "--open-notification".into(),
            "wincmux://notification/../../cmd.exe".into()
        ])
        .is_none());
    }

    #[test]
    fn window_close_choice_distinguishes_full_exit_close_and_cancel() {
        assert_eq!(
            close_choice(MessageDialogResult::Custom(FULL_EXIT_LABEL.into())),
            CloseChoice::FullExit
        );
        assert_eq!(
            close_choice(MessageDialogResult::Custom(CLOSE_WINDOW_LABEL.into())),
            CloseChoice::CloseWindow
        );
        assert_eq!(
            close_choice(MessageDialogResult::Custom("취소".into())),
            CloseChoice::Cancel
        );
        assert_eq!(
            close_choice(MessageDialogResult::Cancel),
            CloseChoice::Cancel
        );
    }
}
