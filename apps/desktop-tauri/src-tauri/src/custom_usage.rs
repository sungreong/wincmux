use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

pub fn arguments(params: &Value) -> Result<Vec<&str>, String> {
    let args = params["argv"]
        .as_array()
        .ok_or("사용량 명령을 확인하세요.")?;
    if args.is_empty() || args.len() > 64 {
        return Err("실행 파일과 인수를 확인하세요.".into());
    }
    args.iter()
        .map(|arg| {
            arg.as_str()
                .filter(|s| s.len() <= 4096 && !s.contains(['\0', '\r', '\n']))
                .ok_or_else(|| "잘못된 명령 인수입니다.".into())
        })
        .collect()
}

pub async fn local(params: Value) -> Result<Value, String> {
    let argv = arguments(&params)?;
    let mut command = Command::new(argv[0]);
    command
        .args(&argv[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    if let Some(cwd) = params["cwd"].as_str() {
        command.current_dir(cwd);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    timeout(Duration::from_secs(20), async {
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or("출력을 읽을 수 없습니다.")?
            .take(65537)
            .read_to_end(&mut bytes)
            .await
            .map_err(|e| e.to_string())?;
        if bytes.len() > 65536 {
            return Err("사용량 출력이 너무 큽니다.".into());
        }
        if !child.wait().await.map_err(|e| e.to_string())?.success() {
            return Err("사용량 명령이 실패했습니다. 로그인 상태를 확인하세요.".into());
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| "사용량 명령이 JSON을 반환하지 않았습니다.".to_string())
    })
    .await
    .map_err(|_| "사용량 조회 시간이 초과되었습니다.".to_string())?
}
