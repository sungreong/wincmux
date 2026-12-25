# 에이전트 제공자 모듈화 계획

작성일 2026-12-14. [Cursor·Gemini CLI 추가 검토](agent-provider-extension-review.md)의 후속 문서입니다. 기준 커밋은 `c540cf3`이고, 코드는 아직 바꾸지 않았습니다.

## 목표

새 에이전트 CLI를 **폴더 하나와 등록 한 줄**로 추가할 수 있게 합니다. 공통 비즈니스 로직(상태 판정, 후속 입력, 알림, 재개 UI)은 어떤 에이전트인지 몰라도 동작해야 합니다.

## 답: 분리하면 가능합니다. 단, 범위가 있습니다

가능한 것은 다음과 같습니다.

- **컴파일 타임 모듈.** `providers/<이름>/` 폴더 하나를 만들고 레지스트리에 한 줄을 추가합니다. 그러면 런처, 감지, 훅, 재개, 계정, UI 목록에 자동으로 나타납니다.
- **비즈니스 로직 무수정.** 새 에이전트를 추가할 때 `Conversation` 상태기계, 후속 입력, 알림, 렌더러 공통 코드는 고치지 않습니다.
- **기능별 선택 지원.** 어댑터가 구현한 기능만 켜집니다. 구현하지 않은 기능은 UI에 "지원 안 함"으로 나오고, 조용히 실패하지 않습니다.

불가능하거나 권하지 않는 것은 다음과 같습니다.

- **런타임 플러그인(사용자가 DLL이나 스크립트를 설치하는 방식).** 화면 인식과 세션 파서는 CLI마다 코드와 테스트가 필요합니다. 설정 파일만으로 표현할 수 없습니다. 비용 대비 이득이 없습니다.
- **CLI 업데이트 비용 제거.** 분리하면 깨지는 위치가 한 폴더로 좁혀질 뿐, 외부 CLI의 화면이나 저장 형식이 바뀌면 그 어댑터는 여전히 고쳐야 합니다.

## 근거: 이미 어댑터 모양이 있습니다

`detector.rs`의 Gemini 처리가 좋은 예입니다. Gemini는 창 제목(OSC 0/2)에 `◇  Ready`, `✦ `, `✋  Action Required`를 씁니다. 코드는 이것을 `ready`, `working`, `blocked`로 바꾼 뒤 공통 상태(`set_state("working", …)`)에 넣습니다(`detector.rs:606` 부근). **"외부 신호를 공통 신호로 바꾸는 부분"과 "공통 신호로 상태를 판정하는 부분"이 개념상 이미 나뉘어 있습니다.** 문제는 둘이 한 구조체와 한 함수 안에 섞여 있다는 점입니다. `gemini_session`, `gemini_title`, `gemini_working_seen` 필드와 `if self.gemini_session` 분기가 그 흔적입니다.

훅도 같습니다. Claude·Codex 훅 이벤트 이름은 우연히 거의 같아서(`SessionStart`, `UserPromptSubmit`, `Stop` …) 외부 이름을 그대로 내부 키로 써 왔습니다. 이름이 다른 에이전트가 들어오는 순간 이 우연이 깨집니다.

## 경계: 무엇이 비즈니스 로직이고 무엇이 어댑터인가

| 구분 | 내용 | 위치(목표) |
|---|---|---|
| 비즈니스 로직 | 상태기계(작업 중·입력 필요·완료·오류), 훅 우선·화면 보조 규칙, 턴 카운트, 후속 입력 전송 조건, 알림 생성·중복 제거, 재개 UI 흐름, 사용량 한도 알림 예약 | `runtime/src/agent/` |
| 어댑터 | 실행 파일 이름, 실행 명령 감지 정규식, 화면 입력창·완료 표시 인식, 창 제목 해석, 훅 설정 파일 경로·이벤트 매핑, 세션 파일 위치·파서, 재개 명령 생성·파싱, 계정 설정 디렉터리 환경 변수, 빠른 명령 템플릿, 한도 메시지 패턴 | `runtime/src/providers/<id>/` |

판단 기준은 하나입니다. **"CLI가 업데이트되면 바뀔 수 있는가?"** 그렇다면 어댑터입니다.

## 목표 구조

### 폴더

```text
runtime/src/
  agent/
    signal.rs        공통 신호 타입
    conversation.rs  상태기계 (현 detector.rs의 공통 부분)
  providers/
    mod.rs           ProviderId, Provider 트레이트, 레지스트리
    claude/          mod.rs, screen.rs, hooks.rs, sessions.rs
    codex/           mod.rs, screen.rs, hooks.rs, sessions.rs
    gemini/          mod.rs, screen.rs, hooks.rs, sessions.rs
    cursor/          mod.rs, screen.rs
```

### 공통 신호

어댑터는 원시 입력(화면, OSC, 훅 이벤트)을 아래 신호로 바꿉니다. 상태기계는 이 신호만 봅니다.

```rust
pub enum HookEvent { SessionStart, PromptSubmit, NeedsInput, ToolDone, TurnDone, TurnFailed, SessionEnd }

pub enum ScreenSignal {
    Composer { visible: bool, empty: bool, startup: bool },
    Working,
    Blocked,
    TurnDone { fingerprint: Option<u64> },
}
```

### 제공자 계약

```rust
pub trait Provider: Sync {
    fn id(&self) -> ProviderId;                       // "claude" 등, DB에 저장되는 값과 동일
    fn label(&self) -> &'static str;
    fn is_program(&self, image: &str) -> bool;        // platform.rs 앵커, 감지
    fn launch_pattern(&self) -> &Regex;               // 셸 입력에서 실행 감지
    fn screen(&self) -> Option<&dyn ScreenAdapter> { None }
    fn hooks(&self) -> Option<&HookSpec> { None }     // 설정 파일 경로, 외부 이벤트 → HookEvent 표
    fn sessions(&self) -> Option<&dyn SessionSource> { None } // 목록, 재개 명령 생성·파싱
    fn account(&self) -> Option<AccountSpec> { None } // 설정 디렉터리 환경 변수
    fn ui(&self) -> UiSpec;                           // 아이콘, 빠른 명령 템플릿, 스킬 경로
}

pub fn registry() -> &'static [&'static dyn Provider] { &[&claude::P, &codex::P, &gemini::P] }
```

`ProviderId`는 경계(RPC 입력, DB 읽기)에서 한 번만 문자열을 검사해 만듭니다. 내부에서는 다시 검사하지 않습니다. 지금 곳곳에 있는 `matches!(provider, "claude" | "codex")`가 이 한 번의 검사로 바뀝니다.

### 렌더러와 원격

- 렌더러는 시작할 때 코어 RPC `agent.providers`로 목록, 라벨, 아이콘, 지원 기능, 빠른 명령 템플릿을 받습니다. `QUICK_ASSISTANTS`, `['claude', 'codex']` 루프, 재개 정규식 같은 하드코딩 목록을 지웁니다.
- Tauri 셸의 `remote_agent.rs` `Launch` enum은 `Shell | Agent(ProviderId)`로 바꿉니다.
- 원격 Python·셸 스크립트(`remote_conversations.py`, `account_usage.py` 등)는 제공자 이름을 직접 알지 않고, Rust가 넘겨주는 매개변수(세션 폴더, 파일 패턴, 환경 변수 이름)를 받습니다.

## 바꾸면 안 되는 것

- **DB에 저장된 제공자 문자열.** `notifications.resume_context`, `agent_followups.provider` 등에 `"claude"`, `"codex"`가 저장돼 있습니다. `ProviderId` 값은 이 문자열과 같아야 하며, 마이그레이션 없이 그대로 읽혀야 합니다.
- **레거시 재개 명령 파싱.** `store.rs`는 예전 형식(`codex resume <id>` 문자열)도 읽습니다. 이 파싱은 Codex 어댑터의 `SessionSource`로 옮기되 동작은 유지합니다.
- **훅 명령 형식.** 이미 사용자 폴더에 등록된 `--agent-hook codex Stop` 명령이 계속 동작해야 합니다. 외부 이벤트 이름 → `HookEvent` 매핑은 기존 이름을 그대로 받습니다.
- **앱 버전.** 이 작업은 버전 규칙(`2.9.999` 상한)과 무관하게 진행하고, 릴리스 때만 규칙에 맞춰 올립니다.

## 진행 단계

각 단계는 한 번에 추가하는 코드가 1,000행 미만이고(`AGENTS.md`), 끝날 때 아래 검증을 통과해야 다음으로 넘어갑니다. 0~5단계는 **동작 변화가 없어야** 합니다.

| 단계 | 작업 | 주요 파일 | 완료 조건 |
|---|---|---|---|
| 0. 안전망 | Claude·Codex의 현재 동작을 고정하는 특성 테스트를 만듭니다. 화면 바이트 → 상태, 훅 이벤트 순서 → 상태, 세션 파일 → 목록·재개 명령. 기존 테스트를 제공자 목록 순회 형태로 묶습니다. | `detector.rs`, `screen.rs`, `conversations.rs` 테스트 | `cargo test` 통과. 테스트가 제공자를 나열하지 않고 레지스트리를 순회 |
| 1. 레지스트리 | `providers/mod.rs`에 `ProviderId`, `Provider`, `registry()`를 만들고 Claude·Codex를 등록합니다. 코어의 `matches!(…, "claude" \| "codex")`와 `account_profiles::TOOLS`, `conversations::Roots`의 고정 필드를 레지스트리 조회로 바꿉니다. | `core.rs`, `store.rs`, `account_profiles.rs`, `conversations.rs`, `hook_config.rs` | 0단계 테스트 통과. 코어 Rust에서 제공자 문자열 비교가 `providers/` 밖에 남지 않음(grep으로 확인) |
| 2. 훅 매핑 | `HookEvent`를 도입합니다. `Conversation::hook()`은 `HookEvent`를 받고, 외부 이벤트 이름 해석은 각 어댑터의 `HookSpec`이 합니다. `hook_config.rs`의 `EVENTS`, `relative`, `command`를 어댑터로 옮깁니다. | `detector.rs`, `hook_config.rs`, `remote_hooks.rs` | 기존 사용자 훅 명령이 그대로 수신됨. 실제 앱에서 Claude·Codex 훅 상태 표시 확인 |
| 3. 화면 어댑터 | `ScreenAdapter`를 도입합니다. `screen.rs`의 Claude 테두리·Codex 마커 규칙과 `detector.rs`의 `gemini_*` 필드·창 제목 해석을 각 어댑터로 옮깁니다. `PromptAgent` enum을 없앱니다. 가장 위험한 단계입니다. | `screen.rs`, `detector.rs`, `core.rs` | 0단계 화면 테스트 통과. 실제 앱에서 로컬 Claude·Codex 완료 감지와 후속 입력 전송 확인 |
| 4. 세션·재개 | `conversations.rs`의 `claude_file`, `codex_file`, `codex_database`를 각 어댑터의 `SessionSource`로 옮깁니다. 재개 명령 생성(`row()`)과 파싱(`store.rs`, 레거시 포함)도 어댑터가 맡습니다. | `conversations.rs`, `store.rs` | 기존 알림의 재개 버튼 동작. 대화 목록 결과가 0단계 테스트와 같음 |
| 5. UI·원격 | RPC `agent.providers`를 추가하고 렌더러 하드코딩 목록을 지웁니다. `Launch`를 `Shell \| Agent(ProviderId)`로 바꾸고 원격 스크립트를 매개변수화합니다. 여러 PR로 나눕니다(렌더러 / Tauri 셸 / 원격 스크립트). | `renderer.shared.js`, `renderer.panes.js`, `renderer.launchers.js`, `renderer.reminders.js`, `agent-command-input.js`, `workspace-skills.js`, `remote_agent.rs`, `remote_*.py`, `account_*.sh/py/ps1` | `UI-GUIDE.md` 기준으로 로컬·SSH·Docker 화면 확인. 렌더러에서 `'claude'`·`'codex'` 리터럴이 i18n과 아이콘 외에 남지 않음 |
| 6. Gemini | `providers/gemini/`를 채웁니다. 먼저 실제 설치본으로 훅 이벤트, 세션 위치, 재개 명령, Windows 실행 형태를 확인합니다. 지원 등급 4(재개)까지 목표로 합니다. | `providers/gemini/`, `registry()` 한 줄, i18n | 공통 코드 수정 없음(diff로 확인). 로컬·원격에서 실행·상태·훅·재개 확인 |
| 7. Cursor | `providers/cursor/`를 등급 2(화면 감지)로 추가합니다. Windows 지원과 훅 계약을 확인한 뒤 등급을 올립니다. | `providers/cursor/`, `registry()` 한 줄, i18n | 공통 코드 수정 없음. `agent` 별칭으로 인한 셸 오탐 없음 |

6·7단계의 "공통 코드 수정 없음"이 모듈화가 성공했는지 판단하는 기준입니다. 공통 코드를 고쳐야 한다면 경계를 잘못 그은 것이므로 그 단계에서 멈추고 경계를 다시 봅니다.

## 분리 후 유지보수

| 작업 | 지금 | 분리 후 |
|---|---|---|
| 에이전트 추가 | 54개 파일, 68곳 이상의 분기 수정 | 어댑터 폴더 1개, 레지스트리 1줄, i18n 라벨 |
| CLI 화면 변경 대응 | `screen.rs`·`detector.rs` 공통 코드 안에서 해당 분기를 찾아 수정. 다른 에이전트에 영향 가능 | 해당 어댑터의 `screen.rs`만 수정. 다른 에이전트 테스트는 영향받지 않음 |
| 세션 형식 변경 대응 | `conversations.rs`의 해당 파서 수정 + 원격 Python 따로 수정 | 해당 어댑터의 `sessions.rs` 수정. 원격 스크립트는 매개변수만 받음 |
| 지원 범위 확인 | grep으로 표를 다시 만들어야 함 | 어댑터의 `Provider` 구현을 보면 됨 |
| 공통 기능 추가(예: 새 알림 종류) | 제공자별로 분기 추가 | 공통 신호만 보고 구현. 제공자 수와 무관 |

남는 비용도 있습니다. CLI가 바뀌면 그 어댑터는 계속 고쳐야 합니다. 4개 제공자를 유지하면 그만큼 추적할 외부 계약이 늘어납니다. 이 비용은 분리로 **위치가 좁아질 뿐** 사라지지 않습니다. 줄이려면 다음 두 가지를 함께 합니다.

- **훅 우선.** 훅이 있는 제공자는 훅 신호를 우선합니다(지금도 그렇습니다). 화면 휴리스틱은 보조로만 씁니다. 훅 계약이 화면 모양보다 덜 자주 바뀝니다.
- **계약 깨짐 감지.** 훅이 등록됐는데 한 세션 동안 한 번도 수신되지 않으면, 또는 세션 폴더가 예상 위치에 없으면, 상태 툴팁에 "이 CLI 버전과 연동 확인 필요"를 표시합니다. 사용자 신고 전에 알 수 있습니다.

## 위험

| 위험 | 대응 |
|---|---|
| 3단계(화면 어댑터)에서 완료 감지 회귀. 후속 입력이 너무 일찍 전송되거나 멈춤 | 0단계 특성 테스트를 먼저 충분히 만듭니다. 3단계는 Claude → Codex → Gemini 순서로 한 제공자씩 옮깁니다 |
| 트레이트가 과설계됨 | 1단계에서는 Claude·Codex가 실제로 쓰는 메서드만 만듭니다. Gemini가 필요로 할 때 추가합니다 |
| 렌더러가 RPC 응답 전에 목록을 그림 | 응답 전에는 런처 목록을 비워 두고, 실패 시 "에이전트 목록을 불러오지 못했습니다"를 표시합니다 |
| 원격 스크립트 매개변수화 중 기존 원격 서버 동작 변화 | 원격 스크립트는 호출 시 전송되므로 버전 불일치는 없습니다. SSH·Docker 실제 환경에서 대화 목록을 비교합니다 |

## 관련 문서

- [Cursor·Gemini CLI 추가 검토](agent-provider-extension-review.md)
- [에이전트 훅과 후속 입력](agent-hooks.md)
- [아키텍처](architecture.md)
