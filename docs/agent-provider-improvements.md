# CLI 제공자 구조 개선 목록

> 0.2.238 후속 조치 — [훅 등록 검사와 승인 알림 수정 내역](agent-provider-p0.md). 아래 B3와 파일 추적 상태는 수정 전 기록이다. 재등록 방법과 남은 제한은 후속 문서를 참고한다.

작성일 2026-12-14. 대상은 커밋 `c540cf3` 위에 커밋되지 않은 작업 트리(버전 `0.2.237`)입니다. 이 문서는 개선할 곳과 순서를 정리합니다. 현재 동작과 사용법은 [CLI 어댑터 적용 현황](agent-provider-implementation.md)에, 목표 구조는 [모듈화 계획](agent-provider-module-plan.md)에 있습니다.

경로는 `apps/desktop-tauri/src-tauri` 기준입니다. 행 번호는 작성 시점 값이므로 수정하면 바뀝니다.

## 현재 상태 요약

계획한 레지스트리와 훅 이벤트 변환은 들어갔습니다.

- `runtime/src/providers/catalog.json`이 도구 ID, 표시명, 훅 경로·이벤트, 재개 플래그, 계정 환경 변수를 한곳에 둡니다. Rust는 `include_str!`로, 렌더러는 `build-ui.mjs`가 만든 `window.wincmuxProviders`로 같은 목록을 읽습니다.
- `providers/{claude,codex,gemini}.rs`와 `*_sessions.rs`가 CLI별 처리를 맡습니다.
- `HookEvent`가 생겼고, Gemini 이벤트(`BeforeAgent`, `AfterTool`, `AfterAgent`)는 공통 신호로 바뀝니다.

검증 결과(측정, 2026-12-14):

| 검사 | 결과 |
|---|---|
| `cargo test` (runtime 크레이트) | 75개 통과 |
| `node --test` 단위 테스트 12개 파일(MCP 포함) | 44개 통과 |
| `check-renderer-syntax.mjs`, `cargo fmt --check` | 통과 |
| `cargo test --workspace` (Tauri 크레이트 포함) | **미실행.** 실행 중인 개발 core가 `target\debug\wincmux-core.exe`를 잠가 `tauri-build`가 접근 거부로 실패 |

새 CLI를 추가할 때 공통 코드를 고치지 않는다는 목표에는 아직 닿지 않았습니다. 아래 목록이 남은 부분입니다.

## 의심 이슈·버그

diff를 읽고 찾은 항목입니다. 코드는 수정하지 않았습니다. 각 항목에 근거 수준(확인, 추론, 확인 필요)을 적었습니다.

| # | 심각도 | 위치 | 내용 | 근거 |
|---|---|---|---|---|
| B1 | 높음 | `runtime/src/hook_config.rs:38` `command()` | Gemini 훅 명령이 Codex와 같은 PowerShell 형식(`& '…\wincmux-core.exe' … \| Out-Null`)으로 등록됩니다(`matches!(provider, "codex" \| "gemini")`). Windows의 Gemini CLI가 훅을 PowerShell이 아니라 `cmd.exe`나 직접 실행으로 돌리면 이 명령은 실패합니다. 훅 실패는 에이전트를 멈추지 않으므로 증상은 "Gemini 훅 수신 없음, 화면 추정으로만 동작"입니다. | 확인 필요. Gemini CLI가 Windows에서 훅 명령을 어떤 셸로 실행하는지 문서와 실제 설치본으로 확인 |
| B2 | 중간 | `runtime/src/main.rs` 훅 진입부, `providers/gemini.rs:6` | 로컬 훅은 `payload["notification_type"]`이 `"ToolPermission"`일 때만 Gemini 승인 대기로 처리합니다. Gemini 훅 입력의 필드 이름이나 값이 다르면 승인 대기 알림이 오지 않습니다. 테스트(`catalog_hooks_map_to_known_signals`)는 매처 문자열을 그대로 넘겨 검사하므로 실제 페이로드 형식은 검증하지 않습니다. | 확인 필요. 실제 Gemini `Notification` 훅 페이로드를 녹화해 테스트 견본으로 추가 |
| B3 | 중간 | `src/remote_hooks.rs` 이벤트 수집부 | 원격 훅은 `Notification`의 실제 `notification_type`을 읽지 않고 `notification_matcher(provider)`를 그대로 넘깁니다(주석: "matcher already filtered"). 매처 없이 등록된 예전 설정이나, 사용자가 같은 이벤트에 다른 매처로 추가한 항목이 있으면 모든 알림이 승인 대기로 바뀝니다. 로컬(`main.rs`)은 페이로드를 확인하므로 로컬과 원격의 판정이 다릅니다. | 추론 |
| B4 | 중간 | `providers/mod.rs:71` `resume_command`, `catalog.json` Gemini `"resume": "--resume"` | Gemini 재개 명령을 `gemini --resume <UUID>`로 만듭니다. 설치된 Gemini CLI 버전이 `--resume`에 세션 UUID를 받지 않고 `latest`나 목록 번호만 받으면 재개가 실패합니다. | 확인 필요. 지원하는 최소 Gemini CLI 버전을 문서에 명시 |
| B5 | 낮음 | `src/remote_hooks.rs` `events`·`relative` 호출부 | 예전 원격 오류 메시지 "Claude Code 또는 Codex를 선택하세요."가 `providers::events`의 영문 메시지 "unsupported hook provider"로 바뀌었습니다. 원격 훅 등록 화면에 영문 내부 오류가 그대로 보일 수 있습니다. i18n 카탈로그에도 없습니다. | 확인(diff) |
| B6 | 낮음 | `runtime/src/followups.rs` `due()` | 대기열 선택을 `GROUP BY session_id, delivery_mode`로 바꿨습니다. 같은 터미널에 전송 방식이 다른 항목이 있으면 두 항목이 한 배치에 함께 선택되므로, 둘 사이의 먼저 넣은 순서는 보장되지 않습니다. 의도라면 주석에 적고, 아니라면 `session_id`로만 묶습니다. | 추론 |
| B7 | 낮음 | `providers/mod.rs:26` `hook_timeout` | Claude·Codex는 `3`, Gemini는 `5000`입니다. 각 CLI의 단위(초와 밀리초)가 다르다는 가정이 코드에 적혀 있지 않습니다. 누군가 값을 "맞추면" Gemini 훅이 5밀리초 또는 5,000초 제한이 됩니다. | 추론. Claude·Codex는 초, Gemini는 밀리초로 알려져 있음(확인 필요) |
| B8 | 낮음 | `bridge/mcp/server.cjs:39,41,44,54,77` | 스킬·계정 관련 MCP 도구의 `provider` 허용값이 `['claude', 'codex']`(`'both'`)로 남아 있습니다. MCP 실행 도구(13행)는 Gemini를 받으므로, MCP로 Gemini를 실행한 뒤 같은 MCP로 Gemini 훅·스킬 작업을 요청하면 스키마 검증에서 거부됩니다. | 확인(코드). 의도 여부는 확인 필요 |
| B9 | 낮음 | `scripts/build-ui.mjs`, `renderer/index.html:404`, `renderer/ssh-workspace.html:345` | `provider-catalog.js`는 빌드 때 `ui-dist`에만 생성되고 `renderer/`에는 없습니다. `renderer/`를 직접 여는 테스트나 도구는 `window.wincmuxProviders`가 없어 `TypeError`로 멈춥니다. 현재 `tauri dev`·`tauri build`는 빌드를 거치므로 영향은 없습니다. | 확인(파일 유무) |
| B10 | 환경 | `target\debug\wincmux-core.exe` | 실행 중인 개발 core 5개가 2026-12-13 09:54 빌드입니다. 위 이슈를 앱에서 재현하거나 반박하려면 먼저 core를 다시 빌드해야 합니다. 지금 앱에서 보이는 동작은 이번 변경 전 코드일 수 있습니다. | 확인(프로세스 경로, 파일 시각) |

확인 순서는 B10 → B1 → B2 → B4입니다. B1·B2·B4는 실제 Gemini CLI 설치본에서 훅 한 번, 승인 요청 한 번, 재개 한 번을 해 보면 함께 판정됩니다.

## P0. 커밋 전에 바로잡을 것

### 1. 새 파일이 추적되지 않음

- **위치:** `runtime/src/providers/` 폴더 전체, `docs/agent-provider-*.md`, `docs/crush-comparison.md`
- **문제:** `runtime/src/lib.rs`가 `providers` 모듈을 선언하고 `scripts/build-ui.mjs`가 `catalog.json`을 읽습니다. 수정된 파일만 커밋하면 다음 빌드가 실패합니다.
- **개선:** 제공자 관련 커밋에 `providers/` 폴더를 함께 스테이징합니다.

### 2. 저장소에 들어가면 안 되는 파일

- **위치:** 저장소 루트의 `libwrap0_7.6.q-33_amd64.deb`, `openssh-server_1%3a9.6p1-3ubuntu13.20_amd64.deb`, `skill_workspace.json`, `artifacts/`, `.agents/`, `.codex/`
- **개선:** `.deb`와 `artifacts/`는 지우거나 `.gitignore`에 추가합니다. `.agents/`·`.codex/`는 팀이 공유할 스킬인지 정한 뒤 커밋하거나 무시 목록에 넣습니다.

### 3. 한 작업 트리에 성격이 다른 변경이 섞임

추가된 행은 추적 파일 1,036행, `providers/` 856행입니다. 합계 약 1,900행이라 `AGENTS.md`의 "한 번에 1,000행 미만" 규칙을 넘습니다. 아래 단위로 커밋을 나눕니다.

| 커밋 | 파일 |
|---|---|
| 제공자 레지스트리·Claude/Codex 이전 | `runtime/src/providers/{mod.rs,catalog.json,claude*.rs,codex*.rs}`, `conversations.rs`, `account_profiles.rs`, `hook_config.rs`, `detector.rs`, `screen.rs`, `core.rs`, `store.rs`, `platform.rs`, `scripts/build-ui.mjs` |
| Gemini 지원 | `providers/gemini*.rs`, `remote_*`, 렌더러의 Gemini 관련 변경, `bridge/mcp/server.cjs`, 테스트 |
| 작업 표시줄 아이콘 | `src/desktop.rs`, `Cargo.toml`의 `Win32_System_LibraryLoader` |
| 설치 프로그램 바로가기 아이콘 갱신 | `windows/hooks.nsh` |
| UI 스타일 | `renderer/form-controls.css`, `renderer/ssh-workspace.*`, `renderer/styles.css` |
| 버전 `0.2.237` | `package.json`, `package-lock.json`, Cargo 매니페스트·잠금 파일, `tauri.conf.json`, `bridge/mcp/server.cjs` |

### 4. 개발 중 core가 예전 바이너리로 실행 중

- **위치:** `target\debug\wincmux-core.exe` 프로세스 5개. 실행 파일 빌드 시각은 2026-12-13 09:54입니다.
- **문제:** 오늘 수정한 runtime 코드(제공자, Gemini 훅)가 개발 중인 앱에 반영되지 않았을 수 있습니다. 같은 이유로 Tauri 크레이트 테스트를 실행할 수 없습니다.
- **개선:** 개발 core와 그 작업 개체를 종료하고 다시 빌드합니다. 그다음 `npm test`를 실행해 Tauri 크레이트 테스트까지 확인합니다.

## P1. 공통 코드에 남은 CLI별 분기

### 5. `providers/mod.rs` 안의 ID별 `match`

레지스트리가 생겼지만 동작 차이는 여전히 `mod.rs`의 문자열 분기에 있습니다. CLI를 하나 추가하면 이 함수들을 모두 고쳐야 합니다.

| 함수 | 행 | 개선 |
|---|---|---|
| `excerpt_field` | 9 | 이벤트 이름 → 필드 이름 표를 `catalog.json`의 각 도구 항목으로 옮김 |
| `notification_matcher` | 18 | `catalog.json`에 `notificationMatcher` 필드 추가 |
| `hook_timeout` | 26 | `catalog.json`에 `hookTimeout` 필드 추가. 단위를 필드 이름이나 주석에 적음(Gemini `5000`, 나머지 `3`이므로 단위가 다른 것으로 보임, 추정) |
| `program` | 75 | `catalog.json`에 `programs: ["claude", "claude.exe", …]` 추가. `codex-*.exe` 같은 접두사 규칙은 `programPrefix` 필드로 |
| `hook_signal` | 120 | 각 도구 모듈의 `signal` 함수를 트레이트 메서드로 바꾸고 레지스트리에서 호출 |
| `initialize_profile`, `profile_script` | 135, 141 | 계정 관련 동작을 도구 모듈 트레이트로 |
| `prepare_session` | 147 | 제공자 ID가 아니라 환경 변수 이름 `"CLAUDE_CONFIG_DIR"`로 분기합니다. 호출부가 ID를 넘기도록 바꿈 |

**권장 형태:** 데이터는 `catalog.json`, 동작은 트레이트로 나눕니다.

```rust
pub trait Adapter: Sync {
    fn signal<'a>(&self, event: &'a str, notification: Option<&str>) -> Option<&'a str> { Some(event) }
    fn screen(&self) -> Option<&dyn ScreenRules> { None }
    fn initialize_profile(&self, _dir: &Path) -> Result<(), String> { Ok(()) }
    fn prepare_session(&self, _dir: &Path) -> std::io::Result<()> { Ok(()) }
}
fn adapter(id: &str) -> &'static dyn Adapter // 레지스트리에서 한 번만 분기
```

### 6. `PromptAgent` 열거형

- **위치:** `runtime/src/screen.rs:64`(정의), 변형 사용 17곳(`screen.rs` 6, `providers/mod.rs` 5, `hook_config.rs` 2, `core.rs`·`detector.rs`·`remote_agent.rs`·`remote_hooks.rs` 각 1)
- **문제:** CLI를 추가할 때마다 열거형 변형을 추가하고, `id()`, `clear_draft()`, `frame()`, `composer()`를 고쳐야 합니다. `composer()`는 Claude와 Codex 규칙을 모두 호출한 뒤 `self ==`로 고릅니다.
- **개선:** `PromptAgent`를 `Option<&'static dyn ScreenRules>`나 제공자 ID로 바꿉니다. Claude 테두리 규칙과 Codex 마커 규칙은 각 모듈의 `ScreenRules` 구현으로 옮깁니다.

### 7. `detector.rs`의 CLI 문자열

- **위치:** `runtime/src/detector.rs`. 테스트를 제외하고 `"claude"`·`"codex"`·`"gemini"` 리터럴이 38곳 있습니다(측정, 정규식 기준).
- **문제:** 상태기계 안에 `gemini_session`, `gemini_title`, `gemini_working_seen` 필드와 실행 감지 정규식(`ASSISTANT`, `AGENT_LAUNCH`, `GEMINI_LAUNCH`)이 남아 있습니다. 창 제목 해석은 `gemini::title_status`로 옮겨졌지만 그 결과를 쓰는 분기는 공통 코드에 있습니다.
- **개선:** 어댑터가 `ScreenSignal::{Working, Blocked, Ready}`를 내도록 하고, 상태기계는 신호만 봅니다. 실행 감지 정규식은 `catalog.json`의 `programs`로 만듭니다.

### 8. 그 밖의 Rust 리터럴

테스트 제외 리터럴 수(측정)와 개선 방향입니다.

| 파일 | 개수 | 개선 |
|---|---|---|
| `runtime/src/conversations.rs` | 15 | `Roots`를 도구 ID → 경로 맵으로. 세션 파서 호출을 레지스트리 순회로 |
| `runtime/src/reminders.rs` | 13 | 한도 메시지 정규식과 표시명을 `catalog.json`에서 |
| `src/workspace_skills.rs`, `src/workspace_skill_groups.rs` | 11, 5 | 스킬 폴더 규칙(`.claude/skills`, `.agents/skills`)을 `catalog.json`의 `skills` 필드로 |
| `src/assets.rs` | 9 | 자산 경로 → 도구 매핑을 `catalog.json`으로. 렌더러 `agentAssetProviders`와 중복 제거 |
| `src/remote_agent.rs` | 8 | `Launch` 열거형을 `Shell \| Agent(ProviderId)`로 |
| `runtime/src/followups.rs`, `store.rs`, `core.rs` | 5, 4, 4 | 레지스트리 조회로 |

## P1. 렌더러에 남은 CLI별 분기

`window.wincmuxProviders`를 쓰는 곳은 7개 파일(`account-local.js`, `remote-agent-composer.js`, `remote-conversations.js`, `renderer.conversations.js`, `renderer.followups.js`, `renderer.hook-registration.js`, `renderer.shared.js`)입니다. 아래 파일은 아직 목록이나 비교를 직접 씁니다(측정, `=== "codex"` 형태와 배열 리터럴 기준 38곳).

| 파일 | 위치 | 개선 |
|---|---|---|
| `account-profiles.js` | 3, 252 | `["claude", "codex"]`를 `wincmuxProviders.filter(p => p.account)`로 |
| `agent-command-input.js` | 4, 25~30, 252 | 명령 접두사(`/`, `$`)를 `catalog.json`의 `commandPrefix`로 |
| `renderer.workspace-viewer.js` | 67, 878, 947~978, 1081 | 도구 목록과 스킬 경로 분기를 카탈로그로 |
| `workspace-skills.js`, `workspace-skill-picker.js`, `workspace-skill-groups.js` | 20~21, 388 / 57, 111 / 610 | Rust 쪽 8번과 같은 `skills` 필드 사용 |
| `workspace-activity.js`, `team-view.js` | 30, 296~301 / 326~327 | 도구 목록을 카탈로그로 |
| `renderer.panes.js` | 737, 746 | Codex 데몬 옵션, Claude 프로필 셸 분기를 카탈로그 플래그로 |
| `renderer.js` | 3267~3268 | 같은 방식 |
| `renderer.launchers.js` | 38~39 | 이전 Gemini 기본 항목 정리 코드. 일회성 마이그레이션이면 기한을 두고 제거 |
| `remote-conversations.js` | 59 | 도구별 표시 분기를 카탈로그로 |
| `ssh-workspace.js` | 254 | 같은 방식 |

## P1. 원격 스크립트와 MCP

### 9. `src/remote_conversations.py`

- **위치:** 13행(`CODEX_HOME`), 92행(재개 명령 사전), 105~171행(Claude·Codex 파서)
- **문제:** 재개 명령 문법이 `catalog.json`과 이 파일에 두 번 있습니다. Rust 파서(`*_sessions.rs`)와 같은 로직을 Python으로 다시 구현했습니다.
- **개선:** 우선 재개 명령과 홈 경로를 Rust가 인수로 넘깁니다. 스크립트는 `include_str!`로 매번 원격에 전송되므로 인수 형식을 바꿔도 원격 서버와 버전이 어긋나지 않습니다.

### 10. `bridge/mcp/server.cjs`

- **위치:** 13행(`terminalAgents`), 39·41·44·54·77행(`enum: ['claude', 'codex']`), 204~206행(Gemini 분기)
- **문제:** MCP 서버는 별도로 배포되므로 카탈로그를 직접 읽지 못합니다. 지금은 손으로 맞춥니다. 39~77행의 스킬·계정 도구는 Gemini를 받지 않으며, 의도인지 누락인지 코드만으로는 알 수 없습니다.
- **개선:** 빌드 단계에서 `catalog.json`을 MCP 번들에 넣거나, 런타임에 core RPC로 목록을 받습니다. Gemini 제외가 의도라면 카탈로그에 `skills: false`처럼 적어 근거를 남깁니다.

## P2. 재발 방지

### 11. 리터럴 검사 스크립트

`scripts/check-renderer-syntax.mjs`처럼 lint 단계에 검사를 추가합니다. `providers/` 밖의 Rust·JS 파일에서 `"claude"`, `"codex"`, `"gemini"` 리터럴 수를 세고, 기준값보다 늘면 실패시킵니다. 기준값은 이 문서의 측정값으로 시작해 위 항목을 고칠 때마다 줄입니다. 테스트 파일과 i18n 카탈로그는 제외합니다.

### 12. 계약 테스트

`providers/mod.rs`의 `catalog_hooks_map_to_known_signals` 테스트는 레지스트리를 순회합니다. 같은 방식으로 다음을 추가합니다.

- 각 도구의 녹화된 화면 바이트 → 입력창 상태
- 각 도구의 세션 파일 견본 → 대화 목록과 재개 명령
- `remote_conversations.py`와 `*_sessions.rs`가 같은 견본에 같은 결과를 내는지

새 CLI를 추가하면 견본만 넣으면 됩니다.

### 13. 연동 깨짐 표시

CLI 업데이트로 훅이나 세션 형식이 바뀌면 지금은 사용자 신고로만 알 수 있습니다. 훅을 등록했는데 세션 동안 한 번도 수신되지 않거나, 세션 폴더가 예상 위치에 없으면 상태 툴팁에 "이 CLI 버전과 연동 확인 필요"를 표시합니다.

## P2. 문서 정리

- `agent-provider-extension-review.md`의 "분기 68곳, 파일 54개"와 Gemini "절반" 설명은 구현 전 수치입니다. 문서 위에 작성 시점과 구현 문서 링크가 있지만, 본문 첫머리에 "구현 전 조사"라고 한 줄 더 적습니다.
- `agent-hooks.md`는 Claude·Codex만 설명합니다. Gemini 훅(`.gemini/settings.json`, `ToolPermission` 알림)을 추가합니다.

## 진행 순서

1. P0 1~4: 커밋 정리와 전체 테스트. 다른 항목보다 먼저 합니다.
2. 11: 리터럴 검사 스크립트를 기준값으로 추가합니다. 이후 작업의 진척이 숫자로 보입니다.
3. 5: `mod.rs`의 데이터성 분기(`notification_matcher`, `hook_timeout`, `program`, `excerpt_field`)를 `catalog.json`으로 옮깁니다. 동작 변화가 없어 위험이 낮습니다.
4. 렌더러 표, 9, 10: 목록성 리터럴을 카탈로그로 바꿉니다.
5. 12: 화면·세션 계약 테스트를 추가합니다.
6. 6, 7: `PromptAgent`와 `detector.rs`의 Gemini 필드를 어댑터로 옮깁니다. 완료 감지 회귀 위험이 가장 크므로 5번 테스트가 있어야 합니다.
7. 13과 문서 정리.

각 단계는 1,000행 미만으로 나누고, 끝날 때 `npm test`와 실제 앱에서 로컬·SSH·Docker 실행, 훅 수신, 후속 입력, 대화 재개를 확인합니다.

## 0.2.238 재점검 (2026-12-14 오후)

0.2.238 작업 트리를 다시 읽고 테스트를 돌린 결과입니다. 코드는 수정하지 않았습니다. 수정 내역은 [P0 수정 내역](agent-provider-p0.md)에 있습니다.

### 검증

| 검사 | 결과 |
|---|---|
| `cargo test` (runtime 크레이트) | 77개 통과 |
| `node --test tests/agent-hooks.test.cjs` | 10개 통과 |
| 버전 | `package.json`, `package-lock.json`, Cargo 매니페스트, `tauri.conf.json`, `bridge/mcp/server.cjs` 모두 `0.2.238` |
| `cargo test --workspace` | 이번 재점검에서는 실행하지 않음. P0 문서에는 데스크톱 43개 통과로 기록됨 |

### 위 항목의 현재 상태

| 항목 | 상태 | 근거 |
|---|---|---|
| B1 Gemini 훅이 PowerShell 형식 | **남음.** `hook_config.rs:35`에 의도를 설명하는 주석이 생겼지만, Windows Gemini CLI가 훅을 PowerShell로 실행하는지는 여전히 확인되지 않았습니다 | 코드 확인. P0 검증은 Docker의 테스트용 CLI로만 함 |
| B2 Gemini 페이로드 형식 | **남음.** 이제 원격도 `hook_event_name == "Notification"`과 `notification_type` 필드에 의존하므로 확인 범위가 넓어졌습니다 | `remote_hooks.rs` 13~20행 |
| B3 원격 Notification 오판 | **해결.** 원격 python3가 실제 `notification_type`을 읽습니다 | `remote_hooks.rs` 13~22행, P0 문서 |
| B4 `gemini --resume <UUID>` | **남음** | 변경 없음 |
| B5 영문 오류 "unsupported hook provider" | **남음** | `providers/mod.rs:61,67` |
| B6 대기열 `GROUP BY session_id, delivery_mode` | **남음.** P0 문서가 "전송 순서는 변경하지 않았다"고 명시. 의도 여부를 정해야 함 | `followups.rs:126` |
| B7 timeout 단위 설명 없음 | **남음** | `providers/mod.rs` `hook_timeout` |
| B8 MCP 스킬·계정 도구가 Gemini 거부 | **남음** | `bridge/mcp/server.cjs:39,41,44,77` |
| B9 `provider-catalog.js`가 빌드 산출물에만 있음 | **남음.** 현재 흐름에는 영향 없음 | 파일 유무 |
| B10 개발 core가 예전 바이너리 | **남음.** `target\debug\wincmux-core.exe` 빌드 시각은 2026-12-13 09:54이고, 이 파일로 core 5개가 실행 중. 설치 파일 검사용 임시 core 2개(`%TEMP%\wincmux-installer-check-…`)도 남아 있음 | 프로세스 목록 |
| P0-1 `providers/` 미추적 | **해결, 단 새 문제 있음(N1)** | `git status` |
| P0-2 `.deb`, `artifacts/`, `skill_workspace.json` | **남음** | `git status` |
| P0-3 커밋 분리 | **더 급해짐.** 스테이징되지 않은 변경이 추가 1,843행, 삭제 1,167행 | `git diff --numstat` |
| P1 구조 개선(5~10) | **남음.** `providers/mod.rs`의 ID 분기, `PromptAgent`, 렌더러·Python·MCP 리터럴 그대로 | 코드 확인 |

### 새로 찾은 문제

| # | 심각도 | 위치 | 내용 | 근거 |
|---|---|---|---|---|
| N1 | 높음 | `runtime/src/providers/catalog.json` | Git 상태가 `AM`입니다. 스테이징 후 작업 트리에 `"uiEnabled": false`가 추가됐지만 인덱스에는 없습니다. 지금 인덱스만 커밋하면 Gemini가 **켜진 상태**로 들어갑니다. | `git status`, `git diff` (확인) |
| N2 | 중간 | `bridge/mcp/server.cjs:13,204~209` | UI는 `uiEnabled: false`로 Gemini를 숨기지만 MCP 실행 도구는 여전히 `'gemini'`를 받아 실행합니다. MCP 서버는 카탈로그를 읽지 않아 이 플래그를 모릅니다. UI에서 끈 기능이 MCP로는 켜져 있습니다. | 코드 확인 |
| N3 | 중간 | Rust 코어 전체 | `uiEnabled`는 렌더러에서만 쓰입니다. 코어의 훅 수신, `hook_config::templates()`, 대화 목록 조회는 Gemini를 계속 처리합니다. 셸에서 `gemini`를 직접 입력하면 감지·훅이 동작합니다. 의도(숨김만)인지 비활성화인지 정해야 합니다. | `grep uiEnabled` 결과가 렌더러뿐 (확인) |
| N4 | 중간 | `runtime/src/hook_config.rs` `valid()`·`count()` | 등록 상태 판정이 현재 실행 중인 core의 **절대 경로**와 정확히 일치하는지 봅니다. 개발 빌드(`target\debug`)와 설치본을 번갈아 쓰면 같은 프로젝트가 서로 "미등록"으로 보이고, 등록할 때마다 설정 파일을 다시 씁니다. Codex처럼 훅 변경 시 신뢰 확인을 다시 묻는 CLI에서는 승인을 반복하게 됩니다. | 추론. P0 문서도 "경로가 다른 정상 설치본도 재등록 대상"이라고 적음 |
| N5 | 중간 | 같은 위치, `.codex/hooks.json`, `.gemini/settings.json` | 이 두 파일은 `.claude/settings.local.json`과 달리 저장소에 커밋되는 경우가 많습니다. 각 사용자의 core 절대 경로가 들어가므로 팀원마다 서로의 경로를 "잘못됨"으로 보고 덮어씁니다. 저장소에 경로 변경 커밋이 반복될 수 있습니다. | 추론 |
| N6 | 중간 | `remote_hooks.rs` Notification 명령, `catalog.json` Gemini 이벤트 | 원격에 python3가 없으면 Notification 신호를 건너뜁니다. P0 문서는 "별도의 PermissionRequest 이벤트는 그대로 처리한다"고 하지만, Gemini 이벤트 목록에는 `PermissionRequest`가 없습니다. python3가 없는 원격에서 Gemini 승인 대기는 훅으로 잡히지 않고 화면 추정에만 의존합니다. Claude는 영향 없음. | 코드 확인 |
| N7 | 낮음 | `remote_hooks.rs` `read()` | 원격 훅 설정을 최대 128 KiB까지만 읽습니다(`host.exec(…, 128 * 1024)`). 로컬은 1 MiB까지 허용합니다. 128 KiB를 넘는 원격 설정은 JSON 오류로 보입니다. | 코드 확인 |
| N8 | 낮음 | `renderer/ssh-workspace.html:338` | 대화 목록 도구 필터에 `Gemini CLI` 옵션이 하드코딩돼 있습니다. Gemini가 꺼져 있어도 필터에는 보이고, 고르면 열기 버튼이 모두 비활성인 목록만 나옵니다. | 코드 확인 |
| N9 | 낮음 | `renderer/renderer.hook-registration.js:44` | `"Gemini CLI is temporarily disabled."` 메시지에 제품명이 들어 있어 다른 도구를 끌 때 그대로 쓸 수 없습니다. 메시지에 `label`을 넣는 편이 카탈로그 방식과 맞습니다. | 코드 확인 |

### 우선순위

1. **N1** 커밋 전에 `catalog.json`을 다시 스테이징합니다.
2. **N2·N3** Gemini를 "숨김"으로 할지 "비활성"으로 할지 정합니다. 비활성이면 MCP와 코어도 같은 플래그를 따라야 합니다.
3. **N4·N5** 등록 판정에 경로 일치를 계속 요구할지 정합니다. 대안: `wincmux-core.exe` 파일 이름과 인수만 보고 판정하고, 경로가 존재하지 않을 때만 다시 등록합니다.
4. **B1·B2·B4·N6** Windows 실제 Gemini CLI로 훅, 승인 요청, 재개를 한 번씩 확인합니다. Gemini를 다시 켜기 전 조건으로 둡니다.
5. 나머지(B5~B9, N7~N9, P0-2·3, P1)는 기존 순서대로 진행합니다.

### 결정: Gemini 끄기 (2026-12-14)

Gemini CLI는 끄기로 했습니다. 이 결정에 따라 위 우선순위를 다음처럼 바꿉니다.

- **N2·N3이 1순위가 됩니다.** 지금 Gemini는 렌더러에서만 꺼져 있습니다(`uiEnabled: false`). 끄기로 했다면 다음 경로도 같은 플래그를 따라야 합니다.
  - MCP 실행 도구: `bridge/mcp/server.cjs:13`의 `terminalAgents`에서 `'gemini'`를 받지 않거나, 받으면 "비활성화된 도구" 오류를 반환합니다.
  - 코어 RPC: `agent.launch_status`, `workspace.hooks.ensure`, 대화 목록·재개가 비활성 도구를 거절하거나 결과에서 빼야 합니다. 카탈로그 플래그를 Rust `Provider` 구조체에도 읽어 한곳에서 판정합니다.
  - 남겨도 되는 것: 이미 등록된 훅의 수신과 셸에서 `gemini`를 직접 입력했을 때의 화면 감지. 사용자가 직접 실행한 CLI의 상태 표시는 막을 이유가 없습니다. 이 경계를 [구현 현황](agent-provider-implementation.md)에 적습니다.
- **N1은 그대로 1순위입니다.** 인덱스의 `catalog.json`에는 `uiEnabled`가 없으므로, 그대로 커밋하면 Gemini가 켜진 채로 들어갑니다.
- **N8·N9**도 이번에 함께 정리합니다. 대화 필터의 `Gemini CLI` 옵션(`ssh-workspace.html:338`)을 카탈로그 기반으로 바꾸고, 비활성 메시지에 제품명 대신 `label`을 씁니다.
- **B1·B2·B4·N6은 보류합니다.** Gemini를 다시 켜기 전 확인 조건으로 남깁니다.
- **B8**(MCP 스킬·계정 도구가 Gemini 거부)은 현재 의도와 맞으므로 문제에서 뺍니다.
- `docs/agent-provider-implementation.md`의 기능 표는 Gemini를 "지원"으로 적고 있습니다. "비활성(0.2.238)"으로 고쳐야 문서와 앱이 맞습니다.

### 최종 정리 (Gemini 끄기 반영)

| 구분 | 항목 |
|---|---|
| 해결 | B3, P0-1(`providers/` 추적) |
| 지금 할 일 | N1 `catalog.json` 다시 스테이징 → N2·N3 MCP·코어도 비활성 플래그 따르기 → 구현 현황 문서의 Gemini를 "비활성(0.2.238)"으로 수정 → N4·N5 훅 등록 판정의 경로 의존 정리 |
| 그다음 | N7·N8·N9, B5·B6·B7·B9, P0-2 불필요 파일 정리, P0-3 커밋 분리 |
| 환경 | B10 개발 core 다시 빌드, 설치 파일 검사용 임시 core 2개 종료 |
| 보류 (Gemini를 다시 켤 때 확인) | B1, B2, B4, N6 |
| 이슈에서 제외 | B8 (현재 결정과 맞음) |
| 구조 개선 | P1 5~10, P2 11~13은 위 항목 뒤에 기존 순서대로 |

이 문서 작성 중 코드는 수정하지 않았습니다.

## 0.2.239 반영 및 재검토

- N1은 비활성 플래그를 포함한 카탈로그로 Git 인덱스를 갱신했다. 전체 변경을 커밋한 상태는 아니다.
- N2·N3은 [구현 현황](agent-provider-implementation.md)의 기준으로 반영했다. MCP와 코어의 관리 작업을 차단하고 기존 훅 수신과 직접 입력 감지를 유지한다. N8의 로컬·원격 대화 필터와 N9의 비활성 안내도 카탈로그를 사용한다.
- N4·N5의 경로 불일치는 재현 가능한 조건이다. 실제 팀에서 반복 커밋이나 신뢰 확인이 발생하는지는 확인하지 않았다. 파일명만으로 같은 실행 파일이라고 판단하면 잘못된 대상이나 이전 빌드를 허용할 수 있다. 현재 경로 검증을 유지하고 사용자별 고정 실행 경로를 별도로 검토한다.
- N6은 기존 설명보다 영향이 크다. 활성 훅이 있는 상태에서 Python 3가 없으면 Notification이 누락되고 승인 제목만으로도 blocked로 전환되지 않았다. B1·B2·B4와 함께 재활성화 전 검증한다.
- N7의 128 KiB 상한은 맞다. SSH와 Docker는 응답이 상한을 초과하면 JSON 해석 전에 크기 초과 오류를 반환한다. 상한을 맞출지는 별도 결정 사항이다.
- B6의 로컬 대기열 순서는 이번 원격 전송 수정과 별개다. 실행 중인 다른 코어를 종료하거나 사용자 파일을 정리하지 않았다.

## 0.2.239 재점검 (2026-12-14)

코드는 수정하지 않았습니다. `cargo test`(runtime 크레이트) 77개 통과.

| 항목 | 상태 | 근거 |
|---|---|---|
| N1 인덱스의 `catalog.json`에 `uiEnabled` 없음 | **해결.** 다시 스테이징됨(상태 `A`, 인덱스에 `uiEnabled` 있음) | `git status`, `git show :…/catalog.json` |
| N2 MCP가 Gemini 실행 | **해결.** `terminalAgents`를 카탈로그의 `uiEnabled`로 만들고, 꺼진 도구에는 "temporarily disabled" 오류 | `bridge/mcp/server.cjs:15,17` |
| N3 코어가 플래그를 모름 | **해결.** `providers::require_enabled`가 설치 확인, 훅 등록, 대화 목록·재개를 막음. 기존 훅 수신과 화면 감지는 유지(의도대로) | `providers/mod.rs:52`, `core.rs:519,541,951,1050`, `conversations.rs:38`, `remote_conversations.rs:31`, `hook_config.rs:56` |
| 구현 현황 문서의 Gemini "지원" 표기 | **해결.** "0.2.239 동작 범위"에 비활성 범위와 다시 켜는 조건(B1·B2·B4·N6) 명시 | `agent-provider-implementation.md` |
| N8 대화 필터의 Gemini 옵션 | **해결** | `ssh-workspace.html`에 `value="gemini"` 없음 |
| N9 비활성 문구에 제품명 | **해결** | `renderer.hook-registration.js`에 해당 문구 없음 |
| N4·N5 훅 등록 판정이 core 절대 경로에 의존 | **남음.** `valid()`가 여전히 `item != &expected["hooks"][0]`로 경로까지 비교 | `hook_config.rs:116` |
| B5·B6·B7 | **남음** | 변경 없음 |
| B10 개발 core | **남음.** `target\debug\wincmux-core.exe`(2026-12-13 09:54 빌드) 프로세스 5개, 설치 파일 검사용 임시 core 2개가 계속 실행 중. `target\release` core 2개가 새로 실행 중 | 프로세스 목록 |
| P0-2 불필요 파일 | **남음.** `.deb` 2개, `skill_workspace.json` | 루트 파일 목록 |
| P0-3 커밋 분리 | **더 커짐.** 스테이징 안 된 변경이 추가 2,361행, 삭제 1,232행. 아직 커밋 없음(`HEAD`는 `c540cf3`) | `git diff --numstat`, `git log` |
| P1 구조 개선 | **남음** | 변경 없음 |
