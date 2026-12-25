//! 훅 신호 작업자. 수집 중에도 다음 신호를 받아, 경계를 믿을 수 없는 수집은 버리고 실패로 남긴다.

use super::{begin_until, finish_until, Event, Runner, Store};
use std::future::pending;
use tokio::sync::mpsc::UnboundedReceiver;

/// 이 세션의 끝나지 않은 요청을 실패로 닫는다. 수동 기록은 세션이 달라 건드리지 않는다.
fn abandon(store: &Store, ws: &str, session: &str, why: &str) -> Result<(), String> {
    if !store.read(|data| {
        data.workspaces
            .get(ws)
            .is_some_and(|s| s.records.iter().any(|r| r.session == session && r.open()))
    }) {
        return Ok(());
    }
    store.update(|data| {
        for record in data
            .workspaces
            .get_mut(ws)
            .into_iter()
            .flat_map(|s| s.records.iter_mut())
        {
            if record.session == session && record.open() {
                record.fail(why);
            }
        }
    })
}

/// 시작 수집 중에는 어떤 신호가 와도 시작 시점이 작업 전이라고 보장할 수 없다.
fn cuts_start(next: &Event) -> &'static str {
    match next {
        Event::Start(_) => "수집 중 다음 요청이 시작되었습니다",
        Event::End(_) => "수집 중 작업이 끝나 변경 범위를 알 수 없습니다",
        Event::Abandon => "수집 중 세션이 끝났습니다",
    }
}

/// 신호를 도착 순서대로 처리한다. 채널이 닫히면 남은 신호를 처리하고 열린 요청을 실패로 닫는다.
pub(super) async fn drive(
    store: &Store,
    run: &dyn Runner,
    ws: &str,
    session: &str,
    provider: &str,
    receiver: &mut UnboundedReceiver<Event>,
) {
    // 수집을 중단시킨 신호. 다음 차례에 처리한다.
    let mut held = None;
    loop {
        let event = match held.take() {
            Some(event) => event,
            None => match receiver.recv().await {
                Some(event) => event,
                None => break,
            },
        };
        let _ = match event {
            Event::Start(title) => {
                let cut = async {
                    let Some(next) = receiver.recv().await else {
                        // 닫힌 터미널의 요청은 작업자가 끝날 때 실패로 닫는다.
                        return pending().await;
                    };
                    let why = cuts_start(&next);
                    held = Some(next);
                    why.to_string()
                };
                begin_until(store, run, ws, session, provider, title, cut)
                    .await
                    .map(drop)
            }
            Event::End(error) => {
                // 종료 뒤의 중복 종료·세션 종료는 버린다. 새 요청만 종료 시점을 오염시킨다.
                let cut = async {
                    loop {
                        match receiver.recv().await {
                            Some(next @ Event::Start(_)) => {
                                held = Some(next);
                                return "수집 중 다음 요청이 시작되었습니다".to_string();
                            }
                            Some(_) => {}
                            None => return pending().await,
                        }
                    }
                };
                finish_until(store, run, ws, |r| r.session == session, error, cut)
                    .await
                    .map(drop)
            }
            Event::Abandon => abandon(store, ws, session, "세션이 끝나 종료 시점을 알 수 없습니다"),
        };
    }
    let _ = abandon(
        store,
        ws,
        session,
        "터미널이 닫혀 종료 시점을 알 수 없습니다",
    );
}
