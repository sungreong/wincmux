# SSH·Docker 안에서 사용하는 WinCMux MCP 검토안

**결론**　첫 검증 범위는 WinCMux가 직접 연 SSH 세션 한 개로 제한한다. 사용자가 해당 접속에서 동의한 동안에만 자기 패널의 상태를 조회한다. 원격 전용 통신과 권한 회수가 입증된 뒤 Docker, SSH 내부 Docker 순서로 확대한다.

Claude의 권한·수명 검토와 Cursor의 기능 분류를 토대로 정리한 설계안이다. 실제 원격 에이전트에서 시험한 결과는 아니다. 연결된 MCP 0.2.309는 8그룹 42개 하위 도구이며 개발본 0.2.310은 코드 검색 5개를 포함한 9그룹 47개다. 중앙 진입점 wincmux_mode는 별도로 센다.

## 1. 사용자가 보는 흐름

1. WinCMux에서 SSH에 접속한다. 기존 터미널은 그대로 열리고 원격 MCP는 기본적으로 꺼져 있다.
2. 사용자가 ‘이번 접속에서 허용’을 선택한다. 서버·계정·컨테이너·폴더·허용 기능과 적용할 에이전트를 확인한다. 보조 프로그램 설치가 필요하면 설치 위치와 제거 방법을 먼저 보여준다.
3. 앱이 직접 실행한 에이전트와 전용 통신이 성립한 뒤에만 ‘내 패널 조회 가능’을 표시한다. 불일치, 미지원, 재시작 필요 상태도 표시한다.
4. 원격 에이전트는 wincmux_mode 하나로 groups → tools → describe → run 순서로 사용한다. guide와 refresh도 동일한 범위로 제한한다. 키워드 검색을 추가할 때는 허용 목록 안에서만 검색하고 개수도 그 목록에서 계산한다.
5. 사용자는 해당 연결만 끄거나 전체 MCP를 끌 수 있다. 꺼져도 터미널 작업은 유지한다. 클라이언트 화면에 오래된 도구가 남아 있어도 실제 실행은 즉시 거부한다.

## 2. ‘들어와 있을 때만’의 판정

| 상황 | 제안 동작 |
|---|---|
| 탭 변경·최소화·별도 창 이동 | 연결과 패널이 동일하면 유지한다. 새로 활성화한 창으로 권한이 이동하지 않는다. |
| 같은 서버, 같은 폴더에 두 번 접속 | 연결과 패널마다 별개로 관리한다. 다른 연결의 ID를 받아도 거부한다. |
| 패널을 원래 창으로 복귀 | 기존 세션이면 유지한다. 독립 창 닫기와 세션 종료를 구분한다. |
| SSH 종료·패널 종료·컨테이너 정지·권한 해제 | 새 요청과 미실행 작업을 거부하고 응답 전에도 유효성을 확인한다. 완료된 작업은 소급 취소하지 않는다. |
| 네트워크 단절·앱 비정상 종료 | 연결 증명을 갱신하지 못하면 차단한다. 단절 후 5초 이내 폐기를 시험 목표로 두고 지연 환경에서 실측한다. |
| 재접속·컨테이너 재생성·잔류 tmux 프로세스 | 새 연결로 다시 승인한다. 예전 권한 및 요청을 복원하거나 재전송하지 않는다. |
| SSH에서 앱을 통해 Docker 진입 | 컨테이너 전용 연결을 별도로 만든다. 부모 SSH 권한은 전달하지 않는다. |
| 셸에서 직접 ssh 또는 docker exec 실행 | 앱이 새 경계를 확인할 수 없으므로 자동 지원하지 않는다. 상위 환경 권한이 상속되는지 별도 시험한다. |

**한계**　같은 원격 계정의 다른 프로세스나 관리자까지 패널 단위로 확실히 분리할 수 있는지는 별도 실증이 필요하다. 환경변수나 경로만으로 호출자를 인증하지 않는다. 격리 수준이 확인되지 않은 공유 환경에서는 기능을 열지 않는다.

## 3. 기능별 허용안

아래 이름은 wincmux_ 접두사를 생략했다. ‘후속’과 ‘제외’는 모두 첫 출시에서 숨기고 실행도 거부한다. 새 도구는 검토 전까지 차단한다.

| 그룹 | 1차 제한 허용 | 후속 검증 | 원격 제외 |
|---|---|---|---|
| system | status, help | — | — |
| terminals | list_terminals | read_terminal, focus_pane, split_pane, start_terminal, start_group_terminal | terminal_input, press_key, close_terminal |
| windows | — | list_windows, create_window, focus_window | move_window, close_window, close_windows |
| workspaces | — | list_workspaces, list_groups | create_workspace, create_group, rename_group, delete_group, move_terminal_to_group |
| history | — | — | list_sent_inputs, jump_to_sent_input, list_account_profiles, list_conversations |
| followups | — | — | queue_followup, send_followup_now, list_followups |
| media | — | upload_images | capture_window |
| skills | — | list_skills, list_skill_groups | preview_skills, check_skill_update, apply_skill, apply_all_skills, remove_skill, share_installed_skill, apply_skill_group |
| code_search 원본 개발 브랜치 | — | codegraph_status, codegraph_query, codegraph_callers, codegraph_impact, codegraph_sync | — |

**1차의 세 도구도 원격 전용 응답이 필요하다.** status는 현재 환경 종류·내 권한·연결 상태만, help는 허용된 스키마와 예시만, list_terminals는 자기 패널의 상태만 반환한다. 개발 폴더, 계정, 다른 패널의 개수, 명령, 경로, 출력 본문, 전역 스킬 문서는 제외한다. 호출자가 scope=all을 지정해도 범위를 확대할 수 없다.

**후속 검토 조건**

- Claude가 제안한 터미널 본문 읽기는 민감한 출력과 에이전트 자신의 대화가 섞일 수 있어 보류한다. Cursor가 지적한 자기 입력 반복과 창 포커스 탈취도 점검한다. 다른 패널과의 협업은 사용자가 특정 대상을 명시적으로 공유하는 별도 기능으로 검토한다.
- 창 도구는 로컬 화면과 활성 창을 변경한다. 같은 환경이라도 임의 포커스 변경은 허용하지 않는다. 창 합치기·종료는 여러 패널에 영향을 준다.
- 파일 전송은 Windows 경로 인자를 받지 않는다. 원격에서 사용자가 고른 파일만 허용할 방법과 경로 경계를 검증한다. 화면 캡처는 호스트가 직접 수행한다.
- 스킬은 해당 프로젝트의 허용된 메타데이터만 검토한다. 코드 검색은 결과 경로와 인덱스 위치를 한 프로젝트로 제한한다. query·callers·impact는 동기화를 동반하므로 읽기 전용으로 간주하지 않는다.

## 4. 개발 착수 전 검토 순서

| 우선순위 | 검토할 기능 | 완료 기준 |
|---|---|---|
| P0 | 환경별 통신 | Windows 기본·보조 파이프를 그대로 전달하지 않는다. SSH 전용 채널과 최소 보조 프로그램으로 단일 요청·해제 실증부터 한다. |
| P0 | 대상 확인 | 앱이 연결 인스턴스, 확인한 호스트, 원격 사용자, 컨테이너 ID, 작업공간, 패널과 세션을 결속한다. 요청 ID나 화면 포커스로 권한을 부여하지 않는다. |
| P0 | 공통 정책 | 전체 설정, 환경 승인, 그룹, 도구, 대상이 모두 허용될 때만 실행한다. 구형 직접 호출, 중첩 호출, 도움말, 검색, 결과 응답에도 동일하게 적용한다. 설정 확인 실패나 구버전은 거부한다. |
| P0 | 권한 회수 | 연결 종료와 승인 철회 시 미실행 요청과 대기 작업을 폐기한다. 목록 갱신 주기 30초와 별개로 매 호출 시 검사한다. |
| P0 | 사용자 제어 | 패널에 범위와 즉시 해제 버튼을 표시한다. 상태 조회로 내 권한을 확인한다. 기록에는 비식별 연결 식별자, 도구, 결정, 시각, 사유만 남긴다. |
| P1 | 등록·복구 | Claude·Cursor·Codex별 실행 시 등록, 적용 시점, 지원 버전, Node나 셸 부재, 기존 사용자 설정 보존, 연결 종료 후 정리를 검증한다. |
| P1 | Docker 확장 | 직접 Docker와 SSH 경유 Docker의 별도 중계 경로를 검증한다. 컨테이너에 호스트 제어 소켓을 주지 않는다. |
| P2 | 검색·편의 기능 | 환경별 한국어·영어 검색 정확도, 호출 수, 응답 크기, 지연과 유휴 메모리를 측정한다. 권한이 바뀌면 캐시도 폐기한다. |

## 5. 출시를 막아야 하는 실패

SSH, Docker, SSH 내부 Docker 각각에서 Claude·Cursor·Codex를 조합한 9개 경우를 시험한다. 지원 환경별로 아래 항목을 모두 통과해야 한다.

- 서로 다른 사용자·서버·컨테이너와 같은 경로의 동시 연결을 준비한다. 다른 환경의 도구 설명, 작업 경로, 창 수, 세션 본문 노출이나 작업 실행은 0건이어야 한다.
- 전체·그룹·개별 도구를 각각 끈다. 이전 도구명, 임의 ID, 오래된 목록, 재사용한 접속 정보로 호출해도 실행되지 않아야 한다.
- 연결 중 탭을 전환하고 창을 분리·복귀한다. 대상 변경이 없어야 한다. 해제 직후 새 실행, 지연 응답 유출, 재연결 후 중복 실행은 모두 0건이어야 한다.
- Windows 파일·화면·계정에 접근할 수 없어야 한다. 로그에 테스트용 비밀 문구나 입력 본문이 없어야 한다.
- 원격 기능을 끈 사용자의 기존 로컬 MCP, 터미널 실행, 사용자 설정이 유지돼야 한다.

## 코드 확인 근거

- [MCP 서버](../bridge/mcp/server.cjs) — visible, route, directory, settingsNow, dispatchTool. 현재 전역 정책과 직접 호출 경로, 전체 목록 및 로컬 정보 반환을 확인할 수 있다.
- [도구 등록부](../bridge/mcp/tools.json) — 도구명과 그룹의 기준이다.
- [터미널 생성](../apps/desktop-tauri/src-tauri/src/ssh_terminal.rs)과 [환경 종료](../apps/desktop-tauri/renderer/ssh-workspace.js) — 접속에 권한을 연결하고 폐기할 후보 지점이다.
- [창 조회](../apps/desktop-tauri/src-tauri/src/focus_mcp.rs)와 [코어](../apps/desktop-tauri/src-tauri/runtime/src/core.rs) — 현재 창 목록과 원격 상태 캐시는 표시용이다. 연결의 유효성을 증명하는 데 사용하지 않는다.
