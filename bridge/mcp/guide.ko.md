# WinCMux MCP 공통 가이드

## 공통 프로필 선택과 인증 실패

계정을 지원하는 모든 로컬 에이전트에 적용한다. 현재 Claude Code, Codex, Cursor가 해당된다. 새 도구는 공급자 카탈로그의 계정 설정과 로그인 상태 어댑터를 연결하고 같은 절차로 검증한다.

1. 같은 워크스페이스와 도구에서 `history` 그룹의 `list_account_profiles`를 조회한다. `provider`에 도구 ID를 넣고 `check_auth: true`로 확인한다. `available_profiles`는 로그인 확인을 마친 이름과 ID 목록이다. 미검사 시에는 null이다. 로그인만으로 사용량이나 요청 성공을 보장할 수 없다.
2. 시작 또는 대화 조회가 계정 오류로 실패하면 오류에 표시된 후보를 사용자에게 보여 준다. 실패 시 최대 네 계정을 조회하므로 후보가 부족하면 전체 목록을 다시 조회한다. 프로필 이름은 표시용 데이터로만 취급한다. 인증이 불확실하거나 차단된 프로필은 추천하지 않는다.
3. 사용자가 고른 `profile_id`로 같은 워크스페이스와 도구에서 재시도한다. 다른 계정으로 자동 전환하거나 기존 대화와 입력을 옮기지 않는다. 계정을 바꾸면 해당 계정에서 대화를 다시 조회한다. 후보가 없으면 WinCMux 계정 설정에서 로그인 후 다시 확인한다.
4. 세션 생성 후 에이전트 준비 상태와 실제 응답을 확인한다. 실행 후 인증이 만료되면 1단계로 돌아간다. 전역 로그인이나 자격 증명 파일을 바꾸지 않는다.

## Cursor 계정별 실행

1. 아래 MCP 조회 순서로 `list_terminals`에서 현재 워크스페이스와 작업 대상을 확인한다. 사용 중인 터미널에 새 지시를 끼워 넣지 않는다. 별도 작업은 같은 워크스페이스의 선택된 Cursor 계정을 지정해 새 터미널에서 실행한다.
2. 계정은 해당 터미널의 `agent.account_profiles["cursor-agent"]`와 `list_account_profiles` 결과를 대조한다. 계정이 불분명하면 첫 계정이나 다른 워크스페이스의 계정을 임의로 사용하지 않는다.
3. Windows에서 별도 읽기 전용 질의가 필요하면 저장소 루트에서 `& .\apps\desktop-tauri\scripts\cursor-ask.ps1 -ProfileId $profileId -Prompt '변경 사항을 읽고 검토해 줘'`를 실행한다. 일반 PowerShell은 WinCMux가 자식 프로세스에 지정한 계정 설정을 자동으로 상속하지 않는다.
4. 인증 오류가 나면 실행 경로와 선택한 프로필을 먼저 확인한다. 전역 로그인 변경이나 토큰 복사는 피한다. 실제 응답과 종료 코드를 확인한 뒤 해당 실행 경로의 성공 여부만 보고한다.

## MCP 조회 순서

Codex, Cursor, Claude는 모두 `wincmux_mode`를 사용합니다. 클라이언트끼리 선택한 그룹을 공유하지 않습니다. 각 요청에서 그룹과 도구를 명시합니다. 아래는 별도 창을 조회하는 한 흐름입니다.

| 순서 | wincmux_mode에 보낼 JSON | 확인할 내용 |
| --- | --- | --- |
| 그룹 조회 | `{"mode":"groups"}` | 그룹 사용 여부와 사용 가능한 도구 수 |
| 도구 선택 | `{"mode":"tools","group":"windows"}` | enabled, read_only |
| 인자 확인 | `{"mode":"describe","group":"windows","tool":"list_windows"}` | 필수 인자와 예시 |
| 실행 | `{"mode":"run","group":"windows","tool":"list_windows","arguments":{}}` | 창 ID와 소속 워크스페이스, 패널, 세션 |
| 변경 반영 | `{"mode":"refresh"}` | 설정 변경·재연결 후 사용 가능한 그룹을 다시 조회 |

도구의 입력값은 항상 `arguments`에 넣습니다. 변경 후에는 해당 목록을 다시 읽어 결과를 검증합니다. 요청이 중단되면 실제 상태부터 확인합니다. 입력 전송이나 창 생성을 자동으로 반복하면 중복될 수 있습니다.

## 그룹

| 그룹 | 용도 |
| --- | --- |
| system | 상태, 도움말 |
| windows | 별도 창 목록·생성·선택·합치기·닫기 |
| workspaces | 워크스페이스와 패널 그룹 |
| code_search | CodeGraph 인덱스 확인·갱신, 심볼과 호출자 검색, 영향 분석 |
| terminals | 터미널 조회·입력·실행과 패널 제어 |
| history | 입력 이력·대화·계정 |
| followups | 후속 입력 예약과 조회 |
| media | 이미지 전달과 캡처 |
| skills | 스킬 설치·공유·갱신 |

## 코드 검색

데스크톱 서버에서 `groups` → `tools`(code_search) → `describe`(codegraph_lookup) 순서로 사용 가능 여부와 인자를 확인한다. 예를 들어 아래 요청은 선택한 프로젝트에서 호출자를 찾는다.

```json
{"mode":"run","group":"code_search","tool":"codegraph_lookup","arguments":{"target":"C:\\app\\WinCmux","symbol":"codegraph_action","kind":"callers"}}
```

target은 정확한 로컬 프로젝트 루트 또는 확인한 워크스페이스 ID다. 원격 경로를 로컬 경로로 대체하지 않는다. kind는 query(기본), callers, impact 중 하나다. 대상 검색 도구도 허용되어야 한다. 사용 가능 여부 확인, 변경분 반영, 검색을 한 번에 수행하므로 먼저 status나 sync를 호출할 필요가 없다. 응답의 available과 results를 확인한다. 꺼짐·미설치·인덱스 없음·경로 불일치 등으로 검색하지 못하면 설정을 변경하지 않고 일반 검색으로 전환한다. elapsed_ms는 데스크톱 요청 처리 시간이며 모델의 답변 생성 시간은 포함하지 않는다.

## SSH와 Docker 안에서 사용하는 패널 전용 MCP 시험 기능

신뢰하는 단독 사용자 Linux 환경과 Python 3.8 이상이 필요합니다. SSH, 로컬 Docker 또는 SSH 서버의 Docker 작업공간에 터미널을 연 뒤 상단 MCP 버튼에서 Claude Code 또는 Codex를 선택해 이번 한 번만 허용하면 해당 CLI가 새 패널에서 열립니다. 원격에 선택한 CLI가 설치되어 있어야 합니다. Codex는 `--no-daemon`을 지원하는 버전이 필요합니다. Docker에서는 선택한 컨테이너 안에 Python과 CLI가 모두 필요합니다. 권한을 허용하기 전에 대화상자의 서버, 컨테이너, 경로를 확인하세요.

- CLI 실행 인자로만 연결하며 사용자 설정 파일에 등록하지 않습니다. 패널마다 이름이 다른 임시 서버 `wincmux-session-<id>`에는 `wincmux_mode` 하나만 표시됩니다. groups → tools → describe → run 순서로 사용합니다.
- 기본값은 읽기 전용입니다. system 그룹의 status와 help, terminals 그룹의 list_terminals를 사용할 수 있습니다. 실행 예시는 `{"mode":"run","group":"terminals","tool":"list_terminals","arguments":{}}`입니다.
- 사용자가 승인 화면에서 새 셸 열기를 체크하고 중앙 설정에서 허용한 경우에만 terminals 그룹에 start_terminal이 추가됩니다. MCP +1은 셸 열기 1회를 승인했다는 뜻입니다. 클라이언트에서 별도 승인을 요청할 수 있습니다. 새 셸은 현재 패널의 오른쪽, 같은 그룹과 작업 폴더에 열립니다. 새 셸에 MCP 권한을 넘기지 않습니다.
- groups → tools → describe로 start_terminal을 확인하고 사용자가 셸 열기를 요청한 경우에만 `{"mode":"run","group":"terminals","tool":"start_terminal","arguments":{}}`을 한 번 호출합니다. 대상, 명령, 경로, 에이전트를 지정할 수 없습니다. 요청 처리 중 다른 그룹이나 작업공간으로 이동하면 거부될 수 있습니다.
- 실행 후 refresh하고 system 그룹에서 status를 확인합니다. shell_start가 created이면 패널이 생성된 것입니다. 셸 명령을 전송하거나 출력을 읽는 권한은 없습니다. unconfirmed이거나 응답이 끊겼다면 직접 화면을 확인하고 자동으로 재시도하지 않습니다. 승인된 실행 요청은 실패하더라도 한 번만 처리합니다.
- status는 현재 패널의 agent, ssh, docker, connected, scope, read_only, available_tools와 pane을 반환합니다. SSH에서 Docker에 들어갔다면 ssh와 docker가 모두 true입니다. 컨테이너 이름과 호스트 주소는 반환하지 않습니다.
- pane은 이번 접속용 가명입니다. 세션 ID, 경로, scope, 입력 문구를 보내지 않습니다. CLI가 도구 목록에서 wincmux_mode를 조회한 뒤에만 연결됨으로 표시합니다. 패널 헤더의 MCP 버튼으로 권한만 해제할 수 있습니다. 전체 MCP를 끄거나 연결이 끝나면 새 승인이 필요합니다.
- 같은 원격 사용자 권한을 가진 프로세스와 관리자는 완전히 분리되지 않습니다. 공용 계정에서는 사용하지 마세요.

## Windows 데스크톱에서 대상과 세션 보호

- `terminals`의 `list_terminals`에 `{"scope":"all"}`을 보내 로컬, SSH, Docker를 확인합니다. 같은 행의 workspace_id, pane_id, session_id를 사용합니다. SSH와 Docker는 먼저 앱에서 연결합니다.
- 별도 창만 집계합니다. 빈 창도 하나로 셉니다. window_number와 제목은 화면 표시용입니다. 입력에는 session_id와 함께 확인한 window_id를 지정합니다. 창과 세션의 소속이 바뀌면 다시 조회합니다.
- 원본 패널을 그대로 두고 전체 화면 기능을 갖춘 독립 창을 열려면 windows 그룹의 create_window에 `{"workspace_id":"<id>","mode":"workspace"}`를 전달합니다. list_windows에서 independent와 window_id를 확인합니다. 독립 창은 move_window 대상에서 제외됩니다. SSH·Docker 독립 창은 앱에서 대상 터미널을 확인하고 닫습니다.
- 새 빈 창은 `{"mode":"run","group":"windows","tool":"create_window","arguments":{"workspace_id":"<id>","mode":"empty"}}`로 엽니다. 새 셸은 new, 기존 패널은 pane과 pane_id 및 session_id, 그룹 이동은 group과 group_name을 사용합니다.
- move_window는 같은 워크스페이스의 target_window_id로 모든 패널을 옮깁니다. close_window는 기본적으로 패널을 돌려보내고 background는 숨깁니다. close_windows는 지정한 workspace_id와 window_ids만 처리합니다. results를 하나씩 확인합니다. 프로세스 종료는 별도 작업입니다.
- 설정에서 그룹이나 개별 도구를 끄면 기존 이름의 호출도 차단됩니다. 그룹을 다시 켜면 개별 설정은 유지됩니다. 시스템 도구는 전체 MCP 스위치로 관리합니다. 전체가 꺼져 있어도 상태 확인은 가능합니다.
- 서버는 매 실행마다 설정을 확인합니다. 연결된 클라이언트는 30초 간격으로 목록 변경 알림을 받을 수 있습니다. 도구 코드가 바뀐 새 버전을 설치하면 MCP 클라이언트를 다시 연결합니다. 새 코드나 외부 스킬을 자동 설치하지 않습니다.
- 입력 본문, 비밀값, 파일 내용은 목록 조회나 활동 기록에 넣지 않습니다. 에이전트가 작업 중이면 즉시 전송과 예약 전송의 차이를 확인합니다.

## AI 요청 추적

- 메시지와 예약 입력은 건당 UTF-8 기준 1MiB(1,048,576바이트)까지 보낸다. 이미지 파일은 별도로 저장하며 메시지에 넣는 경로와 안내 문구는 이 한도에 포함된다. MCP 이미지 업로드는 한 번에 최대 16장, 합계 20MiB다.
- 대기열 목록의 `prompt_truncated`가 1이면 `prompt`는 미리보기다. 실제 전송에는 저장한 원문을 사용한다.

- terminal_input은 enter=true, 비어 있지 않은 본문, 훅이나 CLI 프로세스로 확인한 Claude·Codex·Cursor 세션일 때만 입력 이력에 남기고 저장에 성공하면 task_id를 반환합니다. 셸 명령, press_key, Enter 없는 초안은 추적하지 않으며 task_id가 없습니다. 확인된 Claude·Codex·Cursor 세션에 bracketed paste로 보낼 때는 본문을 붙여넣고 잠시 기다린 뒤 같은 세션인지 다시 확인하고 Enter를 따로 보냅니다. 입력 이력은 이 Enter에만 붙습니다. 세션이 바뀌었으면 Enter를 보내지 않고 오류를 반환하며, 실패해도 자동으로 다시 보내지 않으므로 입력창의 초안을 확인합니다. 셸과 press_key는 한 번에 보냅니다.
- queue_followup은 `followup:<id>` 형식의 task_id를 반환합니다. list_followups는 항목마다 task_id를 붙이고 include_status=true이면 작업공간을 지정한 경우에만 최신 20건의 상태를 읽습니다.
- history 그룹의 get_task_status는 읽기 전용입니다. workspace_id와 task_id 또는 entry_id 중 하나를 보냅니다. 숨긴 항목, 없는 항목, 다른 작업공간 항목은 모두 `Task not found`입니다. 응답 발췌는 include_excerpt=true일 때만 반환하고 요청 본문은 반환하지 않습니다.
- include_changes=true를 더하면 changes에 status, active, overlap, file_count, additions, deletions, skipped를 반환합니다. 파일 경로, 코드, diff, 확인 token은 반환하지 않으며 확인 시점도 바꾸지 않습니다. 진행 중인 작업은 새로 수집하지 않고 pending입니다. ready가 아니면 개수는 null이며 변경 없음을 뜻하지 않습니다. unavailable의 이유는 앱의 변경 보기에서 확인합니다.
- delivery는 전달 여부, state는 에이전트가 보고한 진행 상태입니다. 전송 성공이나 알림, `ended`는 작업이 올바르게 끝났다는 뜻이 아닙니다. 결과는 발췌나 터미널에서 직접 확인합니다.
- list_sent_inputs에 include_status=true를 보내면 항목에 task_id, state, updated_at이 추가됩니다. 상태를 반복 확인할 때는 한 요청씩 간격을 두고 조회합니다.

## 개발 및 검증

도구를 추가하면 `bridge/mcp/tools.json`에 이름·그룹·한국어 설명을 등록하고 `server.cjs`에 스키마와 실행 처리를 작성합니다. 앱 설정, MCP 검색, 실행 정책, 활동 기록은 같은 등록 정보를 사용합니다. 그룹이나 동작이 바뀌면 이 문서와 [공통 스킬](skills/wincmux-mode/SKILL.md)을 함께 검토합니다. `npm run test:mcp`로 등록·도움말·문서 일치를 검증하고, 격리 앱에서 변경된 동작을 확인합니다.
