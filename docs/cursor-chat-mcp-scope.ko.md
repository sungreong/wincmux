# Cursor 채팅과 대화 재개를 위한 WinCMux 변경 범위

2026-12-14 작업 트리 기준 · Cursor Agent와 함께 조사

**기존 CLI 어댑터를 확장한다.** Claude·Codex와 같은 흐름으로 계정을 고르고, 대화를 시작하고, 작업을 기다렸다가 이어 보내고, 종료 후 같은 대화를 다시 열 수 있어야 한다. WinCMux MCP 서버와 런타임, 로컬·원격 UI가 대상이다. Cursor의 `.cursor/mcp.json` 변경은 필요 없다. Cursor에서 WinCMux 도구를 직접 호출하도록 연결하는 작업은 별개다.

## 1. 기존 어댑터와 변경 지점

[CLI 어댑터 적용 현황](agent-provider-implementation.md)에 설명된 구조가 이미 있다. [개선안](agent-provider-improvements.md)의 Rust `trait Adapter`는 제안 단계다. 공통 동작은 기존 모듈을 통해 연결하고 Cursor 화면과 이벤트 해석만 제공자 모듈에 둔다. 새 트레이트 도입은 선행 조건에서 제외한다.

| 축 | 위치 | 역할 |
| --- | --- | --- |
| 카탈로그 | `apps/desktop-tauri/src-tauri/runtime/src/providers/catalog.json` | id·aliases·resume·hookPath·events·account·quick·launcher. `build-ui.mjs` → `window.wincmuxProviders` |
| 모듈 동작 | `providers/{claude,codex,cursor,gemini}.rs` + `*_sessions.rs` | 화면·훅 신호·설치 프로브·대화 스캔 |
| 공통 분기 | `providers/mod.rs` | `get`/`resume_command`/`program`/`hook_signal`/`PromptAgent` |
| 런타임 | `core.rs`, `detector.rs`, `screen.rs`, `followups.rs`, `conversations.rs` | 세션·상태·후속·재개 목록 |
| 원격 | `src/remote_agent.rs` `Launch`, `ssh_terminal.rs`, `ssh_window.rs` | SSH/Docker 실행·훅·입력 |
| MCP | `bridge/mcp/server.cjs` | 도구 스키마·시작·입력·후속 |

## 2. 두 실행 명령을 같은 세션으로 인식하기

이 PC의 사용자 PATH에서 `agent --version`은 `2026.12.10-bbb5732`를 반환했다. `agent.cmd`와 `cursor-agent.cmd`의 SHA-256이 같고 두 PowerShell 스크립트도 서로 같다. 다른 환경의 `agent`는 별도 프로그램일 수 있다.

| 항목 | 상태 | 근거 |
| --- | --- | --- |
| 카탈로그 별칭 | 이미 됨 | `catalog.json` `cursor-agent.aliases: ["agent"]` |
| 프로세스→제공자 | 이미 됨 | `providers::program`: `cursor-agent(.cmd/.exe/.ps1)` **와** `agent`/`agent.cmd` → `PromptAgent::Cursor` (`id()`=`"cursor-agent"`) |
| 훅·런처 정규화 | 이미 됨 | `workspaceHookProvider` / `prepareLocal`: 첫 토큰이 id 또는 aliases면 `cursor-agent` |
| PATH 프로브 | 부분 | `cursor::launch_status`는 `cursor-agent.cmd/.exe/.ps1`만 검색. `agent`만 설치된 경우를 놓친다 |
| 셸 실행 감지 정규식 | 부분 | `detector.rs` `ASSISTANT`/`AGENT_LAUNCH`/`RESUME`에 `cursor-agent`만 있고 단독 `agent` 없음. 텍스트만으로는 실행과 재개를 놓칠 수 있다 |
| MCP 시작 명령 | 부분 | `wincmux_start_terminal`은 `cursor-agent.cmd`/`cursor-agent`만 전송. enum에 `agent` 없음 |

공식 실행 파일 경로나 활성 훅으로 Cursor임을 확인한 뒤 내부 ID를 `cursor-agent`로 통일한다. 임의의 출력에 등장하는 단어 agent는 무시한다. 설치 검사·로그인·시작·재개가 같은 실행 파일을 사용해야 한다. MCP 공개 ID는 유지하고, 별칭을 허용한다면 입력 경계에서만 변환한다.

## 3. 기능별 비교

O는 코드 경로가 있음을, △는 일부 경로만 지원함을 뜻한다. X는 미지원 또는 비활성, —는 해당 없음이다. 실제 환경별 통과 여부는 5절에 따로 기록했다. Gemini는 현재 UI에서 비활성화돼 있다.

| 기능 | Claude | Codex | Gemini | Cursor | 주요 근거 |
| --- | --- | --- | --- | --- | --- |
| 카탈로그·런처 | O | O | X(`uiEnabled:false`) | O | `catalog.json` |
| 별칭 | — | — | — | △(`agent`) | aliases + `program` |
| 로컬 설치 프로브 | —(PATH 가정) | — | O | △ | `agent.launch_status` → `cursor::launch_status` |
| 계정 프로필 UI | O | O | X | O | `account`=`CURSOR_CONFIG_DIR`, `account-profiles.js` |
| MCP `profile_id` | O | O | X | X | `launchProfile`: claude/codex만 |
| 훅 등록(로컬) | O | O | X(UI off) | O | `.cursor/hooks.json`, `hook_signal`/`cursor::signal` |
| 훅 등록(SSH/Docker) | O | O | △ | O | `remote_hooks` / `hooks-ensure` 테스트 |
| Permission/승인 매처 | O | O | O(ToolPermission) | X | `notification_matcher`: cursor 없음 → 화면·Stop 의존 |
| 화면 입력창 감지 | O(frame) | O(marker) | O(title 등) | O(`cursor::composer` `→`) | `screen.rs` Cursor 분기 |
| 작업 상태(훅+화면) | O | O | △ | O | `core` SessionEnd 시 Cursor `prompt_agent` 갱신 |
| 대화형 입력(UI) | O | O | △ | O | paste 후 150ms → Enter (`renderer.panes.js`) |
| MCP `terminal_input` | O | O | △ | △ 미제출 관측 | paste+`\r` 동일 write → Cursor에 초안 잔류 가능 |
| 후속 입력(코어) | O | O | △ | △(실제 전송 확인 필요) | `followup.schedule` / `deliver_followup` |
| MCP 후속 문구 | Claude/Codex만 명시 | 동일 | — | **△** | 스키마 설명만 좁음. 런타임은 provider 무관 |
| 대화 스캔·`resume_command` | O | O | O(스캔) | O | `cursor_sessions` / `resume_command` → `cursor-agent --resume <id>` |
| 로컬 resume UI | O+네이티브 picker | O+picker | △ | **△** 목록·필터 O, footer picker·빈문구는 Claude/Codex 고정 | `renderer.conversations.js` |
| 원격 재개 | O | O | △ | △ | `remote_conversations.py` 명령 생성 확인, 실제 재개 검증 필요 |
| 카탈로그 `quick` 플래그 | O | O | X | X(`quick:false`) | 카탈로그 |
| Claude Desktop 열기 | O | — | — | — | `agent.claude_desktop` / `conversationOpenLabel` null |
| 사용량 쿼타 바 | O | O | — | △(로그인·설치 문구, progress 없음) | account UI 테스트 |

## 4. 구현 순서와 완료 조건

아래 항목은 모두 동등성 완료 조건이다. 순서는 구현 의존성을 따른다.

1. **시작과 계정 선택** — `bridge/mcp/server.cjs`의 두 시작 도구와 `launchProfile`을 수정한다. 현재 `wincmux_list_account_profiles`는 Cursor를 조회하지만 시작 시 `profile_id`를 거부한다. 기본·지정 계정과 환경 계정을 구분하고, 유효하지 않은 프로필로 다른 계정이 열리지 않게 한다. `CURSOR_CONFIG_DIR`가 해당 세션에만 적용되는지 확인한다.
2. **즉시 전송** — `wincmux_terminal_input`은 붙여넣기와 Enter를 한 번에 쓴다. UI의 `renderer.panes.js`는 붙여넣고 150ms 뒤 Enter를 보낸다. 두 경로의 차이를 비교하고 Cursor에서 제출을 분리해 검증한다. 쓰기 성공과 실제 제출을 구별한다. 제출 여부가 불명확하면 자동으로 Enter를 반복하지 않는다. 기존 초안, 한글, 여러 줄, 붙여넣기 미지원도 시험한다.
3. **상태와 후속 전송** — `providers/cursor.rs`의 `composer`와 `signal`, `screen.rs`, `detector.rs`, `followups.rs`를 대조한다. 빈 입력창이나 응답 이벤트만으로 완료 처리하지 않는다. 승인 대기·작업 중·완료·오류·중단이 팀 보기와 MCP에 일치해야 한다. 승인 대기나 사용자 초안이 있으면 자동 전송하지 않는다. 훅 누락·프로세스 교체·세션 종료 시 다른 셸로 입력이 새지 않아야 한다.
4. **대화 목록과 재개** — `renderer.conversations.js`와 `remote-conversations.js`의 Claude·Codex 고정 문구와 직접 선택 버튼을 제공자별 지원 정보로 구성한다. Cursor의 인자 없는 `--resume` 선택기와 특정 ID 재개를 모두 시험한다. 프로젝트·하위 폴더·계정 경계를 지키고 손상된 기록이나 만료된 ID는 복구 방법을 안내한다.
5. **화면과 MCP 설명** — 런처, 빠른 명령, 계정, 활동·팀 필터, 오류 안내에서 Cursor가 빠진 분기를 확인한다. `quick:false`여도 `renderer.shared.js`에 기본 템플릿이 있으므로 중복 추가하지 않는다. `wincmux_queue_followup` 등 Claude·Codex로 한정된 설명을 갱신한다. 사용량 수치가 없으면 확인 가능한 계정 정보와 사용량 링크를 제공한다.

## 5. 검증 기록과 남은 시험

2026-12-14에 아래 다섯 파일의 Node 테스트 18개가 통과했다. 원격 테스트는 모의 데이터에서 Cursor 제목과 재개 명령 생성을 확인한다.

```powershell
node --test bridge/mcp/server.test.cjs apps/desktop-tauri/tests/adapter.test.cjs apps/desktop-tauri/tests/remote-conversations.test.cjs apps/desktop-tauri/tests/launch-profiles.test.cjs apps/desktop-tauri/tests/team-inventory.test.cjs
```

### 실제 로컬 MCP에서 관측한 미제출

첫 요청과 작업 중 추가 요청 모두 긴 한글을 넣고 `enter=true`를 보낸 뒤 입력창에 글이 남았다. 별도 Enter 후 각각 제출되거나 후속 목록에 들어갔다. 단일 쓰기가 원인인지는 대조 시험이 필요하다.

1. Cursor 세션을 로컬에서 준비 상태(`→` empty)로 둔다.
2. MCP: `wincmux_terminal_input` `{ session_id, text: "<긴 한글 문단>", enter: true }`.
3. `wincmux_read_terminal` / 화면: 초안 잔류 여부·턴 시작 여부 확인.
4. 잔류 시 `wincmux_press_key` `{ session_id, key: "enter" }`로 제출되는지 기록.
5. 대조: UI 입력창 제출(붙여넣기 후 150ms+Enter)과 Claude/Codex에 동일 MCP 호출.
6. 수정 후 합격: Cursor에서도 `enter: true` 한 번으로 제출되고, 초안이 비고 작업 상태가 진행된다. 회귀로 Claude/Codex 동일 시나리오 유지.

### 환경별 인수 시험

| 환경 | 추가로 확인할 항목 |
| --- | --- |
| 로컬 | 두 실행 명령, 기본·지정 계정, 재시작 후 같은 대화 ID, CLI 미설치·로그아웃 |
| SSH | 원격 PATH와 홈, 원격 계정·훅·이력 격리, 연결 해제와 재접속 |
| Docker | 컨테이너별 경로와 계정, 훅 재등록, 재시작 후 보존된 기록과 사라진 기록 구분 |
| WinCMux MCP | 일반·그룹 시작, 한 번만 제출, 목록 상태, 후속 순서와 취소, 종료 시 오발송 방지 |

세 환경에서 UI로 시작 → 입력 → 승인 대기 → 완료 → 후속 → 재개를 Claude·Codex와 대조한다. 원격 MCP는 현재 읽기 전용 목록 범위에서 상태를 확인한다. 원격 쓰기 지원 확대는 별도 API 변경으로 분리한다.

`bridge/mcp/real-agent-smoke.cjs`는 이미 `cursor-agent`를 받는다. 이 테스트는 후속 큐를 사용하므로 즉시 전송 회귀 시험을 별도로 추가한다. `when_ready`, `after_completion`, `at_time`과 별도 도구 `wincmux_send_followup_now`를 구분한다. 실계정 전체 시험과 실제 SSH·Docker 검증은 아직 남아 있다.
