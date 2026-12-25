# WinCMux 팀 보기 구현안

0.2.304 작업 트리 기준 설계안이다. 아래의 새 함수명과 기본값은 제안이다. 경로는 apps/desktop-tauri 기준이다.

## 1. 같은 워크스페이스에서 작업 인계

원본 에이전트의 활동·메시지 창에서 ‘작업 인계’를 누른다. 같은 워크스페이스의 실행 중인 다른 에이전트를 선택하고 인계 초안을 편집한다. 대상 이름과 그룹을 확인하고 ‘준비되면 전송’을 눌러야 대상 큐에 들어간다. 원본 작업과 대기열은 유지된다.

### 현재 경로

| 단계 | 로컬 | SSH와 Docker |
|---|---|---|
| 구성원 수집 | renderer/renderer.js 의 teamInventory와 renderer/team-inventory.js 의 localTeamWorkspace | renderer/ssh-workspace.js 의 remoteInventory |
| 공통 화면 | renderer/workspace-activity.js 의 mount → renderer/team-view.js 의 publish → renderer/team-timeline.js 의 open, display | 동일 |
| 전송 | sendTeamMessage → followup.schedule, when_ready | sendTeamMessage → agent-submit, receipt:true |
| 이전 결과 | historyLoad에 workspace_id와 session_id 전달 | historyWorkspace 우선, activity.history 사용 |

### 변경 순서

1. renderer/team-handoff.js에 순수 함수 listTargets(space, source), buildDraft(source, selectedHistory), resolveTarget(space, identity)를 둔다. index.html과 ssh-workspace.html 양쪽에서 team-timeline.js보다 먼저 불러온다.
2. team-view.js에서 timeline 생성 시 최신 inventory를 다시 읽는 콜백을 주입한다. 일반 렌더링은 visibleSpaces를 사용한다. 실시간 갱신이 꺼진 경우 전송 직전에는 캐시 무효화와 재조회가 필요하다. 로컬 refreshTeamInventory가 이미 teamStructure.invalidate와 loadAgentStates를 호출한다.
3. 후보는 원본과 같은 ws.key의 groups[].members 중 id가 있고 running이며 ended가 아니고 activityTool(row)이 other가 아닌 세션이다. 원본과 중복 세션을 제외한다. 작업 중인 대상은 대기열로 들어간다고 표시한다. 원본이 아직 작업 중이면 동시 수정 위험을 안내한다. 같은 워크스페이스도 실제 셸의 현재 디렉터리는 다를 수 있다.
4. team-timeline.js의 기존 dialog 안에 인계 모드를 둔다. 기존 target.row는 원본에 고정한다. 별도 상태에 원본·대상 세션 ID, 워크스페이스 키, 대상 제공자, 초안, 전송 중 여부를 둔다. 일반 답장용 drafts와 분리한다. 원본이 종료돼도 기록이 남아 있으면 인계 초안 작성은 허용한다.
5. 최초 초안은 요청 발췌, 응답 발췌, 사용자가 채울 다음 작업으로 구성한다. runtime의 detector.rs snapshot은 완료된 정상 Hook 턴에만 work_reply를 제공한다. 비어 있으면 ‘응답 기록 없음’을 표시한다. 과거 기록은 사용자가 날짜와 요청을 보고 선택했을 때만 별도 구역에 추가한다. 현재 요청과 직전 작업의 답변을 자동 조합하지 않는다.
6. 인계 모드의 폼 제출과 Ctrl+Enter는 동일한 분기를 사용한다. 대상 ID·워크스페이스·제공자를 최신 목록에서 다시 확인하고 달라졌으면 초안을 보존하고 전송을 막는다. 재조회 전부터 중복 제출을 막는다. sendTeamMessage(대상행, 초안)를 1회 호출한다. 실패 시 편집 내용을 유지한다. 응답이 불명확하면 자동 재시도하지 않는다.
7. 성공 시 대상 큐 등록만 표시한다. 원본 답장 초안, 기존 예약, 세션을 건드리지 않는다. 타임라인 갱신으로 편집 중인 초안을 덮지 않는다. 터미널 원문, 환경 변수, 전체 Diff를 자동 첨부하지 않는다. 번역은 i18n.catalog.js, 스타일은 workspace-activity.css에서 공통 관리한다.

### 완료 조건

- A에서 B로 보낼 때 A의 기존 답장 초안과 대기열이 유지되고 B로 한 건만 전달된다. 대상이 없으면 이유를 표시한다.
- 대상 종료·교체, 다른 워크스페이스의 동명 세션, 더블 클릭, 한글 조합 중 Enter, 전송 실패, 실시간 갱신 중 편집을 점검한다.
- 로컬과 SSH 및 Docker에서 동일한 조작으로 검증한다. 다른 창이나 서버로의 인계, 새 CLI 실행은 후속 범위다.

## 2. 작업 중 무출력 알림

첫 단계는 현재 관측 가능한 세션만 대상으로 한다. ‘10분간 터미널 출력 없음’을 초기 제안값으로 두고 사용자가 끌 수 있게 한다. 실행 실패나 승인 대기로 상태를 바꾸지 않는다.

- renderer/renderer.js의 session.output은 다른 워크스페이스를 조기에 반환한다. 따라서 화면 이벤트만으로 비활성 워크스페이스의 무출력을 판정하지 않는다. renderer/ssh-workspace.js에서는 message.data 수신 및 message.agent 갱신을 관찰한다.
- renderer/activity-silence.js에 공통 관찰기를 둔다. 창·환경·세션별로 working 관측 시작, 마지막 출력 또는 새 Hook 단계, 알림 여부를 메모리에 보관한다. 같은 상태의 반복 조회는 활동으로 세지 않는다. 30초 간격으로 검사하고 한 무출력 구간에 한 번만 알린다.
- 관측 중단, 연결 해제, 절전 복귀, 세션 교체 시 관찰을 다시 시작한다. blocked, idle, done, error 및 종료는 제외한다. 첫 버전은 앱 내부 안내와 해당 터미널 이동만 제공한다. 출력이 계속되는 스피너는 놓칠 수 있다.
- 전체 세션 지원 시 src-tauri/runtime/src/detector.rs에서 별도로 마지막 출력 시점을 기록한다. changed_at_ms는 상태·출처·사유 변경 시각이며 last_output은 감지 로직이 초기화하므로 재사용하지 않는다. 원격과 로컬에서 실제 출력이 런타임까지 전달되는지 각각 검증한다.
- 가짜 시계로 임계점 전후, 중복 억제, 재출력 후 재알림, 연결 중단과 복귀를 테스트한다.

## 3. 완료 후 변경 확인과 검증

### 3A. 읽기 전용 변경 확인

타임라인의 ‘현재 변경 확인’에서 해당 워크스페이스의 기존 Git 화면을 연다. 로컬 renderer.workspace-viewer.js는 viewer-git-status와 viewer-git-diff를, 원격 ssh-workspace.js는 viewerCall의 git-status와 git-diff를 사용한다. 대상 환경 전환을 확인한 뒤 연다. 조회 실패와 변경 없음은 구분한다. 기존 페이지 처리를 유지한다.

표시는 ‘워크스페이스 현재 변경’으로 한정한다. Git 상태에는 기존 미커밋 변경, 다른 작업자의 수정이 섞이고 이미 커밋한 수정은 빠진다. 요청 시점 전후의 파일 목록만 비교해도 같은 파일의 추가 수정이나 작업자를 판별할 수 없다.

### 3B. 실제 검증 실행

사용자가 환경별로 등록한 빌드 또는 테스트를 명시적으로 실행한다. 첫 단계에서는 프로젝트 파일에서 명령을 자동 실행하지 않는다. 공통 결과 모델을 먼저 정의하고 로컬·SSH·Docker 실행기는 분리한다.

| 필드 | 의미 |
|---|---|
| runId, workspaceKey, sessionId, completedAt | 검증 실행과 원본 완료 기록 연결 |
| command, cwd, startedAt, finishedAt | 실행한 명령과 실제 환경 기록 |
| exitCode, outcome, logTail | 종료 코드, 결과, 길이를 제한한 출력 |

에이전트 입력창과 분리된 프로세스로 실행한다. 성공은 종료 코드 0, 실패는 0 이외의 정상 종료로 판정한다. 취소·시간 초과·연결 해제·실행 오류는 별도 표시한다. 실행 중 새 작업이 완료되어도 기존 결과를 새 작업에 붙이지 않는다. 결과에는 검증 시각과 명령을 표시한다. 테스트 개수는 구조화된 결과가 있을 때만 제공한다.

## 검증 순서

1. apps/desktop-tauri/tests에 team-handoff.test.cjs, activity-silence.test.cjs를 추가해 순수 함수와 가짜 시계 테스트를 실행한다.
2. 기존 team-inventory.test.cjs와 remote-agent-composer.test.cjs를 함께 실행한다. team-view-ui.cjs에 원본 보존, 대상 전송, 취소와 오류 시나리오를 추가한다.
3. UI-GUIDE.md에 따라 격리된 숨김 창으로 로컬·SSH·Docker에서 키보드 조작, 포커스 복귀, 좁은 화면과 번역을 확인한다. 검증 명령은 임시 프로젝트에서 성공·실패·시간 초과·연결 단절을 각각 재현한다.
