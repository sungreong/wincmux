# Cursor·Gemini CLI 추가 검토

검토일 2026-12-14. 코드는 바꾸지 않았습니다. 이 문서는 커밋 `c540cf3` 기준 구조를 검토한 결과입니다.

## 목표

Cursor(`cursor-agent`)나 Gemini CLI(`gemini`)를 **모듈처럼** 넣을 수 있는지 판단합니다. 이 문서는 다음 세 가지를 다룹니다.

1. 지금 구조에 붙일 수 있는가.
2. 그대로 붙이면 어떤 문제가 생기는가.
3. 붙인 뒤 유지보수는 얼마나 어려워지는가.

## 결론

- **붙일 수는 있습니다. 모듈처럼 붙일 수는 없습니다.** 에이전트 종류는 한곳에 정의돼 있지 않습니다. Rust 코어, Tauri 셸, 렌더러 JS, 원격 셸·Python 스크립트에 `"claude" | "codex"` 분기로 흩어져 있습니다.
- 측정값: 정규식으로 찾은 하드코딩 분기는 **68곳, 27개 파일**입니다(`"claude" | "codex"`, `=== "codex"` 같은 형태). `codex` 문자열이 나오는 소스 파일은 **54개**입니다(`renderer/`, `src-tauri/src`, `src-tauri/runtime/src`, `ui-dist` 제외). 정규식이 놓친 곳이 있을 수 있으므로 하한값으로 봅니다.
- Gemini는 이미 **절반쯤 들어와 있습니다**. 원격 실행(`remote_agent.rs`의 `Launch::Gemini`), 사용량 한도 감지(`reminders.rs`), 화면 감지 일부(`detector.rs`의 `gemini_session`, `screen.rs`의 `gemini_composer`), 자산 분류(`assets.rs`)가 있습니다. 훅, 대화 재개, 계정 프로필, 빠른 명령, 후속 입력은 없습니다. 알림 편집기에는 "Gemini (개발 예정)"으로 비활성화돼 있습니다.
- Cursor는 자산 분류(`.cursor/`, `.cursorrules`)에만 등장합니다. 실행·감지·훅·재개 경로는 전혀 없습니다.
- **권장:** 세 번째 에이전트를 같은 방식(분기 하나 더 추가)으로 넣지 않습니다. 먼저 Provider 레지스트리를 만들어 Claude·Codex를 그 위로 옮기고, 그다음에 Gemini를 넣습니다. Cursor는 Windows 네이티브 지원과 훅 형식을 확인할 때까지 "터미널 출력 감지만 지원" 등급으로 둡니다.

## 현재 구조에서 에이전트가 쓰이는 곳

에이전트 하나를 "완전 지원"하려면 아래 열한 곳을 모두 채워야 합니다. 각 칸은 지금 어떤 방식으로 에이전트를 구분하는지 보여 줍니다.

| 기능 | 위치 | 구분 방식 | Claude | Codex | Gemini | Cursor |
|---|---|---|---|---|---|---|
| 에이전트 실행 감지 | `runtime/src/detector.rs` `ASSISTANT`, `AGENT_LAUNCH` 정규식 | 이름 정규식 | O | O | O | X |
| 프로세스 앵커(후속 입력 대상) | `runtime/src/platform.rs` `terminal_agent_anchor` | 실행 파일 이름 `codex.exe`·`claude.exe`·`gemini.exe` | O | O | 부분(아래 참고) | X |
| 입력창·완료 화면 인식 | `runtime/src/screen.rs` `PromptAgent`, `agent_prompt_state` | enum `Unknown/Claude/Codex` + 화면 휴리스틱 | O | O | 부분(`gemini_composer` 플래그) | X |
| 상태 판정 | `runtime/src/detector.rs` `Conversation` | 공용 상태기계 + `gemini_*` 필드 3개 | O | O | 부분 | X |
| 훅 수신 | `detector.rs` `hook()` | `matches!(provider, "codex" \| "claude")` | O | O | X | X |
| 훅 등록 | `runtime/src/hook_config.rs` `EVENTS`, `relative`, `command` | 테이블 + match + `if provider == "codex"` | O | O | X | X |
| 원격 훅 | `src/remote_hooks.rs`, `src/remote_agent.rs` | `Launch` enum | O | O | 실행만 | X |
| 대화 목록·재개 | `runtime/src/conversations.rs` `Roots{claude, codex}`, `claude_file`, `codex_file`, `codex_database`, `row()`의 `resume_command` | 구조체 필드 + 파일 형식별 파서 | O | O | X | X |
| 재개 컨텍스트 저장 | `runtime/src/store.rs` `resume_context`, 레거시 파서 | `matches!(tool, "claude" \| "codex")`, 명령 문자열 패턴 | O | O | X | X |
| 계정 프로필 | `runtime/src/account_profiles.rs` `TOOLS`, `core.rs` 731~782행 | 2원소 고정 배열 + `CLAUDE_CONFIG_DIR`·`CODEX_HOME` | O | O | X | X |
| 렌더러 UI | `renderer.shared.js` `QUICK_ASSISTANTS`·빠른 명령 템플릿, `renderer.panes.js`, `renderer.launchers.js`, `renderer.reminders.js`, `agent-command-input.js`, `workspace-skills.js`, `i18n.catalog.js` 등 | 배열·정규식·`includes` 분기 | O | O | 아이콘·라벨만 | 자산 탭만 |

두 가지를 함께 봐야 합니다.

- **Rust와 JS에 같은 목록이 따로 있습니다.** 예를 들어 렌더러의 `['claude', 'codex'].map(... 'workspace.hooks.ensure' ...)`(`renderer.shared.js:1739`)와 코어의 `hook_config::EVENTS`는 같은 사실을 두 번 적습니다. 한쪽만 고치면 UI에는 버튼이 생기지만 코어는 `unsupported hook provider`를 돌려줍니다.
- **원격 경로는 별도 언어로 한 번 더 있습니다.** `remote_conversations.py`, `account_usage.py`, `account_foreground.sh`, `account_status.ps1`가 로컬 Rust 로직의 일부를 다시 구현합니다.

## Gemini CLI를 붙일 때

### 붙이기 쉬운 부분

- 실행: 원격은 이미 됩니다. 로컬은 런처 프리셋과 `QUICK_ASSISTANTS`에 항목을 넣으면 됩니다.
- 사용량 한도 알림: `reminders.rs`가 이미 `gemini`를 받습니다.
- 화면 감지: `detector.rs` 테스트 `gemini_title_requires_a_working_turn_and_visible_composer`, `screen.rs` 테스트 `gemini_placeholder_is_empty_but_a_typed_draft_is_not`가 있습니다. 기반이 있습니다.

### 붙이기 어려운 부분

1. **훅.** `hook()`는 두 제공자만 받고, 이벤트 이름도 Claude·Codex 이름(`SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `Stop`)으로 고정돼 있습니다. Gemini CLI 훅은 이벤트 이름이 다릅니다(`BeforeAgent`, `AfterAgent`, `BeforeTool`, `AfterTool`, `Notification` 등, 추정·확인 필요). 이벤트를 내부 공통 이벤트로 바꾸는 매핑 계층이 필요합니다. 지금은 이 계층이 없고, 외부 이벤트 이름이 곧 내부 상태 전이 키입니다.
2. **대화 재개.** Gemini는 세션을 `~/.gemini/tmp/<프로젝트 해시>/` 아래에 저장합니다(추정·확인 필요). `conversations.rs`는 `Roots`에 `claude`·`codex` 필드만 있고, 파일 형식별 파서를 제공자마다 직접 씁니다. 세 번째 파서와 세 번째 `Roots` 필드, `row()`의 재개 명령 분기, `store.rs`의 재개 명령 문자열 파서, `renderer.panes.js:4099`의 재개 정규식을 모두 바꿔야 합니다.
3. **프로세스 앵커.** `platform.rs`는 `gemini.exe`를 찾습니다. npm으로 설치한 Gemini CLI는 Windows에서 `gemini.cmd` → `node.exe`로 실행됩니다(추론). 이 경우 네이티브 앵커로는 잡히지 않고 `script_runners`(`node.exe`·`bun.exe`) 경로에 의존합니다. node 프로세스가 여러 개면 어느 것이 Gemini인지 이름만으로 구분하지 못합니다. 후속 입력 예약이 잘못된 프로세스에 묶이거나 묶이지 않을 수 있습니다.
4. **계정 프로필.** `TOOLS`가 `[(&str, &str); 2]` 고정 배열입니다. Gemini에 `CLAUDE_CONFIG_DIR`·`CODEX_HOME` 같은 설정 디렉터리 환경 변수가 있는지 확인해야 합니다. 없다면 프로필 기능은 지원하지 않는다고 명시해야 합니다.
5. **`detector.rs`의 특수 필드.** 이미 `gemini_session`, `gemini_title`, `gemini_working_seen` 세 필드가 공용 `Conversation`에 들어 있습니다. 상태 판정 로직 안에 제공자별 `if`가 늘어나는 패턴이 이미 시작됐습니다.

## Cursor를 붙일 때

Gemini의 2~5번 문제를 모두 가지며, 추가로 다음이 있습니다.

1. **Windows 지원.** Cursor는 macOS·Linux·WSL을 먼저 지원했습니다. Windows 네이티브 지원 여부와 실행 파일 형태는 확인이 필요합니다(추정). WinCMux 로컬 터미널은 ConPTY이므로, 네이티브 지원이 없으면 로컬에서는 WSL 안에서만 쓸 수 있습니다. 그러면 훅의 `wincmux-core.exe` 경로 호출, 프로세스 앵커, 설정 디렉터리 경로가 모두 WSL 경계를 넘어야 합니다. 원격(SSH·Docker)에서는 이 문제가 없습니다.
2. **명령 이름.** 실행 파일 이름이 `cursor-agent`이고 최근 `agent` 별칭이 생겼습니다(추정). `agent`는 일반 단어라 `ASSISTANT`·`AGENT_LAUNCH` 정규식에 넣으면 셸 출력에서 오탐이 생깁니다. 테스트 `mentioning_claude_in_shell_output_does_not_identify_an_agent`가 막으려는 문제가 그대로 커집니다.
3. **훅 형식.** Cursor 훅은 `.cursor/hooks.json`에 `beforeSubmitPrompt`, `beforeShellExecution`, `afterFileEdit`, `stop` 같은 이벤트를 씁니다(추정·확인 필요). 승인 대기(`PermissionRequest`)에 정확히 대응하는 이벤트가 없을 수 있습니다. 그러면 "입력 필요" 상태는 화면 감지에만 의존합니다.
4. **TUI 휴리스틱.** `screen.rs`의 입력창 인식은 제공자별 화면 모양(Claude의 테두리, Codex의 `›` 마커와 `? for shortcuts`)에 맞춘 코드입니다. Cursor용 규칙과 테스트를 새로 만들어야 합니다.
5. **자산 분류 충돌.** `renderer.js`의 `agentAssetProviders`는 `.agents/`와 `AGENTS.md`를 `codex`·`cursor`·`kiro`·`opencode`에 같이 넣습니다. 스킬 목록(`workspace-skills.js`)도 Cursor를 넣으면 같은 파일이 두 제공자에 중복 표시됩니다.

## 그대로 붙이면 생기는 문제

1. **빠진 곳이 조용히 실패합니다.** 분기가 `_ => Err(...)`나 `return null`로 끝나는 곳이 많습니다. 하나를 빠뜨리면 컴파일은 통과하고, 기능은 런타임에 조용히 동작하지 않습니다. 예: UI에서 Gemini 대화를 재개하려 하면 `resume_context`가 `None`을 돌려 알림에 재개 정보가 저장되지 않습니다. 사용자에게는 재개 버튼이 없는 것으로만 보입니다(추론).
2. **문자열 비교라 컴파일러가 돕지 못합니다.** Rust 쪽 `Launch`, `PromptAgent`는 enum이지만 서로 다른 enum이고 변형 목록도 다릅니다(`PromptAgent`에는 Gemini가 없음). 나머지는 `&str` 비교입니다. 새 변형을 추가해도 `match` 누락 경고가 나는 곳은 일부뿐입니다.
3. **상태기계 오염.** `Conversation`은 모든 제공자가 공유하는 구조체입니다. 제공자별 필드(`gemini_*`)와 조건이 늘면 한 제공자 수정이 다른 제공자의 완료 판정을 깨뜨릴 수 있습니다. 이 파일은 이미 1,355행이고, 후속 입력·알림·재개가 모두 이 판정에 의존합니다.
4. **원격과 로컬의 불일치.** 원격은 Gemini를 실행할 수 있지만 로컬은 빠른 실행 목록에 없습니다. 반대로 로컬에만 있는 기능도 생깁니다. `UI-GUIDE.md`가 요구하는 로컬·SSH·Docker 공통 패턴을 지키기 어렵습니다.

## 유지보수 비용

### 추가 비용은 "제공자 수 × 기능 수"로 늘어납니다

지금 구조에서는 기능 하나를 추가할 때 제공자마다 분기를 넣고, 제공자 하나를 추가할 때 기능마다 분기를 넣습니다. 2개에서 4개로 늘리면 열한 개 기능 지점 각각에서 분기가 두 배가 됩니다. 테스트도 같습니다. 지금 `detector.rs` 테스트는 `for provider in ["claude", "codex"]`처럼 제공자를 직접 나열합니다.

| 항목 | 지금(2개) | Gemini 추가 | Gemini·Cursor 추가 |
|---|---|---|---|
| 하드코딩 분기(측정 68곳 기준, 비례 추정) | 68 | 약 100 | 약 130 |
| 화면 휴리스틱 세트(`screen.rs`) | 2 | 3 | 4 |
| 대화 파일 파서(`conversations.rs`) | 3(Claude 1, Codex 2) | 4 | 5 |
| 훅 설정 형식(`hook_config.rs`, 원격 포함) | 2 | 3 | 4 |

분기 수는 추정입니다. 분기 대부분이 제공자 목록을 나열하므로 제공자 수에 비례한다고 가정했습니다.

### 외부 CLI 변경이 가장 큰 비용입니다

WinCMux는 외부 CLI의 비공개 계약 네 가지에 의존합니다.

1. **TUI 화면 모양.** 입력창 테두리, 플레이스홀더 문구, 마커 문자. CLI가 UI를 바꾸면 완료·입력 가능 판정이 틀립니다. 후속 입력이 너무 일찍 전송되거나 영원히 대기합니다.
2. **세션 저장 형식.** JSONL 필드, SQLite 스키마(Codex는 이미 `state_5.sqlite`처럼 버전이 붙은 파일을 읽습니다), 디렉터리 구조.
3. **훅 이벤트 이름과 페이로드.**
4. **재개 명령 문법.** `claude --resume <id>`, `codex resume <id>` 같은 문자열을 `store.rs`와 렌더러 정규식이 직접 파싱합니다.

Claude·Codex는 업데이트가 잦습니다. 제공자가 늘면 이 네 가지 계약을 추적할 대상도 늘어납니다. 네 개 제공자면 매주 어느 하나가 바뀐다고 봐야 합니다(추정). 지금은 계약이 깨졌는지 알려 주는 장치가 없습니다. 사용자가 "완료 알림이 안 온다"고 보고해야 압니다.

### 담당자가 알아야 할 범위가 넓어집니다

한 제공자를 고치려면 Rust 코어, Tauri 셸, 렌더러 JS, 원격 Python·셸, 다국어 카탈로그를 모두 읽어야 합니다. 한 제공자의 지원 범위가 어디까지인지 답하는 파일이 없습니다. 위 표를 매번 grep으로 다시 만들어야 합니다.

## 권장 구조: Provider 레지스트리

"처음부터 에이전트가 여러 개였다면 어떻게 만들었을까"를 기준으로 설계했습니다.

### 데이터 모양

제공자 하나를 설명하는 정의를 코어에 한 번만 둡니다. 렌더러와 원격 스크립트는 이 정의를 코어 RPC(`agent.providers` 같은 메서드)로 받습니다.

```rust
pub struct ProviderDef {
    pub id: &'static str,                      // "claude" | "codex" | "gemini" | "cursor"
    pub label: &'static str,
    pub programs: &'static [&'static str],     // 실행 파일 이름, 프로세스 앵커와 감지에 사용
    pub config_env: Option<&'static str>,      // CLAUDE_CONFIG_DIR, CODEX_HOME …
    pub hooks: Option<HookSpec>,               // 설정 파일 경로, 외부 이벤트 → 내부 이벤트 매핑
    pub sessions: Option<&'static dyn SessionSource>, // 대화 목록·재개 명령
    pub screen: Option<&'static dyn ScreenRules>,     // 입력창·완료 화면 규칙
    pub capabilities: Capabilities,            // hooks, resume, profiles, followups …
}

pub enum HookEvent { SessionStart, PromptSubmit, NeedsInput, ToolDone, TurnDone, SessionEnd }
```

### 이 구조로 바뀌는 점

- `hook()`는 외부 이벤트 이름이 아니라 `HookEvent`를 받습니다. 제공자별 이름 차이는 `HookSpec`의 매핑 표가 흡수합니다.
- `Conversation`의 `gemini_*` 필드는 `ScreenRules` 구현 안으로 들어갑니다. 공용 상태기계는 제공자를 모릅니다.
- `Capabilities`가 UI 노출을 결정합니다. 재개를 지원하지 않는 제공자는 재개 버튼이 처음부터 없습니다. 조용한 실패가 "지원 안 함" 표시로 바뀝니다.
- 테스트는 레지스트리를 순회합니다. 제공자를 추가하면 공통 테스트가 자동으로 그 제공자도 검사합니다.
- 한 파일이 "이 제공자는 어디까지 지원되는가"에 답합니다.

### 지원 등급

모든 제공자를 완전 지원할 필요는 없습니다. 등급을 나누면 Cursor처럼 불확실한 제공자도 낮은 비용으로 넣을 수 있습니다.

| 등급 | 포함 기능 | 필요한 정의 |
|---|---|---|
| 1. 실행 | 런처, 아이콘, 자산 분류 | `id`, `label`, `programs` |
| 2. 화면 감지 | 작업 중·완료 상태, 후속 입력(화면 기준) | + `screen` |
| 3. 훅 | 정확한 상태, 승인 대기 알림 | + `hooks` |
| 4. 재개 | 대화 목록, 재개, 알림에서 재개 | + `sessions` |
| 5. 계정 | 계정 프로필 전환 | + `config_env` |

## 진행 순서

각 단계는 끝날 때 기존 테스트와 실제 앱 동작으로 확인합니다.

1. **레지스트리 도입, 동작 변화 없음.** `ProviderDef`를 만들고 Claude·Codex를 등록합니다. 코어의 `matches!(…, "claude" | "codex")`를 레지스트리 조회로 바꿉니다. 기존 테스트가 그대로 통과해야 합니다.
2. **렌더러가 목록을 코어에서 받기.** `QUICK_ASSISTANTS`, 훅 등록 루프, 재개 정규식을 레지스트리 기반으로 바꾸고, 하드코딩 목록은 지웁니다. 같은 사실을 두 곳에 두지 않습니다.
3. **훅 이벤트 매핑 계층.** `HookEvent`를 도입하고 Claude·Codex 매핑을 표로 옮깁니다.
4. **`Conversation`에서 제공자별 필드 분리.** `gemini_*` 필드를 `ScreenRules`로 옮깁니다.
5. **Gemini 등급 4까지 추가.** 실제 Gemini CLI로 훅 이벤트 이름, 세션 저장 위치, Windows 실행 형태(`gemini.cmd` → `node.exe`)를 먼저 확인합니다.
6. **Cursor 등급 2로 추가.** Windows 네이티브 지원과 훅 형식을 확인한 뒤 등급을 올립니다.

1~4단계는 Claude·Codex만으로도 이득이 있습니다. 분기가 줄고, 지원 범위를 한 파일에서 볼 수 있습니다. 5~6단계는 각각 레지스트리 항목 하나와 제공자 전용 파서·화면 규칙만 추가합니다.

한 번에 추가하는 코드는 1,000행 미만으로 유지합니다(`AGENTS.md`). 위 단계는 그 기준으로 나눴습니다.

## 하지 말아야 할 것

- **`"claude" | "codex"`를 `"claude" | "codex" | "gemini"`로 바꾸는 방식.** 가장 빨라 보이지만 68곳 이상을 고쳐야 하고, 빠뜨린 곳은 조용히 실패하며, 다음 제공자 때 같은 작업을 반복합니다.
- **`agent`라는 실행 이름을 감지 정규식에 넣는 것.** 셸 출력 오탐이 생깁니다. Cursor는 실행 파일 경로나 프로세스 정보로 구분합니다.
- **Cursor를 처음부터 완전 지원으로 약속하는 것.** Windows 지원과 훅 계약이 확인되지 않았습니다.

## 확인이 필요한 외부 사실

아래는 기억에 의존한 내용입니다. 구현 전에 각 CLI 최신 문서와 실제 설치본으로 확인합니다.

| 항목 | Gemini CLI | Cursor |
|---|---|---|
| Windows 네이티브 실행 형태 | npm 설치 시 `gemini.cmd` → `node.exe` (추정) | 지원 여부 확인 필요 |
| 훅 설정 위치·이벤트 이름 | `.gemini/settings.json`, `BeforeAgent`·`AfterAgent`·`BeforeTool`·`AfterTool`·`Notification` (추정) | `.cursor/hooks.json`, `beforeSubmitPrompt`·`stop` 등 (추정) |
| 승인 대기 이벤트 | `Notification` 계열 (추정) | 대응 이벤트 없음 가능성 |
| 세션 저장 위치 | `~/.gemini/tmp/<해시>/` (추정) | `~/.cursor/` 하위 (추정) |
| 재개 명령 | `gemini --resume` (추정) | `cursor-agent resume`, `--resume <id>` (추정) |
| 설정 디렉터리 환경 변수 | 확인 필요 | 확인 필요 |

## 관련 문서

- [에이전트 제공자 모듈화 계획](agent-provider-module-plan.md)
- [에이전트 훅과 후속 입력](agent-hooks.md)
- [에이전트 수명 주기 계획](agent-lifecycle-plan.md)
- [아키텍처](architecture.md)
