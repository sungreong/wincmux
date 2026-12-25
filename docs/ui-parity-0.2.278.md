# WinCMux 0.2.278 로컬·SSH·Docker 화면 비교

로컬은 `apps/desktop-tauri/renderer/index.html`, SSH와 Docker는 `ssh-workspace.html`에서 시작한다. 두 진입점의 스크립트 전체를 대조하고, 별도 파일에서 같은 화면을 만드는 함수와 공통 모듈을 실제로 호출하는 부분을 추적했다. 공급업체 라이브러리를 제외하면 로컬 69개, 원격 58개 중 51개 스크립트를 함께 불러온다. 공통 파일 안에도 환경별 분기가 있으므로 이 수치는 기능 일치율을 뜻하지 않는다.

## 이번에 통합한 부분

| 기능 | 확인된 차이 | 적용 결과와 코드 |
| --- | --- | --- |
| 알림·활동·완료·전송 이력 | 로컬은 오른쪽 패널, 원격은 `showModal()`로 입력을 차단하고 이동 시 닫힘 | `notification-panel.js`가 탭과 버튼, 폭 조절, Ctrl+Shift+N을 공유한다. 원격은 화면 폭 900px 초과에서 열어 둔 채 터미널을 사용하며 좁은 창은 오른쪽에 겹쳐 연다. |
| 알림 표시와 읽음 | 원격은 행 전체가 이동 버튼이고 워크스페이스별 읽음과 새로고침 버튼이 없었음 | `notification-groups.js`에서 요약·펼치기·이동·숨김·읽음 버튼을 생성한다. `notification-timeline.js`의 일괄 처리 단위를 재사용한다. 원격은 기록 시각, 로컬은 터미널 번호를 보조 정보로 쓴다. |
| 숨긴 터미널 | 원격에만 별도 모달과 한 방향 복원 | `hidden-terminal-picker.js`에서 버튼 옆 목록, 그룹, 배지, Esc, 오른쪽·아래 복원, 종료 버튼을 공유한다. Ctrl+Shift+H로 연다. 종료와 재배치는 각 세션 관리자가 실행한다. |
| 상단 도구 | 원격 대화 이력은 실행 도구 옆, 설정은 종 왼쪽에 있었음 | 알림, 예약, 대화 이력, 화면 설정 순으로 배치한다. 원격 대화 이력은 작업 폴더가 열린 뒤 표시한다. |
| 글꼴과 문자 폭 | 원격에 고정 글꼴·크기·배경색이 있었고 Unicode 11 추가 모듈이 누락됨 | `terminal-defaults.js`에서 글꼴 목록, 크기 한계, 줄 높이, 테마, 스크롤 버퍼와 문자 폭 초기화를 공유한다. 로컬 ConPTY 옵션은 로컬에서만 쓴다. |
| 입력 대기열 | 로컬은 글자 버튼, 원격은 아이콘 버튼으로 따로 생성 | `composer-queue.js`와 `form-controls.css`에서 긴 미리보기의 줄임표와 즉시 전송·일시 정지·재개·취소 버튼을 공유한다. 원격 미리보기는 서버가 반환한 범위까지만 표시한다. |
| 대화 이력 | 같은 검색과 날짜 필터, 다른 정렬 동점 처리와 페이지 설정 코드 | `conversation-controls.js`에서 검색·필터·정렬·용량·페이지 전환·보기 설정을 처리한다. 즐겨찾기와 숨김 식별자는 기존 저장 형식을 유지한다. |
| 등록 폴더 | 경로 검사, 저장, 안내 메시지와 로딩 표시가 두 곳에 복사됨 | `viewer-folder-picker.js`에서 읽기·검증·저장과 메시지를 공유한다. 폴더 키에는 각 환경의 경로와 연결 정보를 유지한다. |
| 현재 파일에서 찾기 | 원격에는 여러 파일의 내용 검색만 있고 미리보기 내부 찾기 막대가 없었음 | `viewer-find.js`에서 결과 개수, 일치 강조, 이전·다음, Enter·Shift+Enter를 처리한다. 원격 텍스트·코드와 Markdown 소스에서 사용한다. |

## 큰 HTML 파일의 오류

로컬과 원격 모두 크기 설정을 팝오버로 바꾼 뒤에도 이전 `details` 요소를 열려고 했다. 이 때문에 용량을 초과한 파일에서 설정 안내가 사라졌다. `viewer-popovers.js`에서 한도 저장, 바이트 변환, 안내와 설정 열기를 함께 처리한다.

## 공통 모듈과 남은 차이

아래는 소스 대조 결과다. 별도 구현이 남은 기능의 모든 조작을 세 환경에서 실행한 것은 아니다.

| 영역 | 같은 코드 | 별도 구현 또는 남은 차이 |
| --- | --- | --- |
| 터미널 메뉴·배치 | `pane-header-actions.js`, `terminal-management.js`, `pane-arrangement.js` | 이동 대상 선택과 가장자리 판정은 `renderer.js`와 `ssh-workspace.js`에 남아 있다. 로컬은 레이아웃 RPC, 원격은 `remote-pane-layout.js`를 호출한다. |
| 검색·복사·링크·스크롤 | `terminal-search.js`, `terminal-copy.js`, `terminal-links.js`, `terminal-scroll-jump.js` | 클립보드 전송, 경로 해석, 터미널 출력 복원은 연결별 처리다. |
| 입력창과 예약 | `agent-command-input.js`, `agent-command-manager.js`, `remote-shell-composer.js`, `composer-queue.js` | `renderer.followups.js`의 실패 항목 복원과 `remote-agent-composer.js`의 붙여넣은 초안 확인은 상태가 다르다. 명령 제출·예약 저장소도 분리돼 있다. |
| 계정·훅 | `account-profiles.js`의 선택·관리 화면과 프로필 표시 | `account-local.js`와 `ssh-workspace.js`의 실행·인증 연결 및 훅 등록 흐름은 별도다. 로컬 계정 카탈로그 동기화를 원격에 복제하지 않았다. |
| 대화 복원 | 검색과 목록 제어 | `renderer.conversations.js`와 `remote-conversations.js`에 행·도구 선택 버튼 생성이 남아 있다. 재개 시 원래 연결과 폴더를 확인하는 절차를 유지했다. |
| 뷰어와 Git | 폴더 필터, 미디어, 강조, Markdown, 자동 갱신, 파일 내 찾기 | 두 환경 모두 Git 상태·차이 보기가 있다. 트리 생성, 변경 내용 렌더링, 페이지 조회는 별도다. 로컬의 언어 직접 선택과 에이전트 파일 탭은 원격에 동일하게 제공되지 않는다. |
| 활동·팀·오류 | `workspace-activity.js`, `team-view.js`, `input-history*.js`, `task-history.js`, `error-notifications.js`, `ui-toast.js`, `renderer.reminders.js` | 목록 원본과 이동 대상은 각 환경에서 가져온다. 오류와 패널 열림 상태는 환경별로 유지한다. |
| 스킬 | `workspace-skills.js`, `workspace-skill-picker.js`, `workspace-skill-groups.js` | 설치 위치와 읽기·쓰기는 각 환경의 작업 폴더를 따른다. |
| 단축키·보조 도구 | 패널 단축키와 터미널 메뉴 동작 | 전체 단축키 도움말, 상단 빠른 명령, 메모, 입력 자료 관리, 전역 배율 조작은 원격에서 동일한 진입점을 확인하지 못했다. |
| 워크스페이스·연결 | 폴더 선택과 공통 표시 규칙 | 로컬 목록·폴더 그룹, SSH 인증·호스트, Docker 컨테이너, 연결 해제와 MCP 지원 범위는 구분한다. |

## 검증 결과

| 검사 | 관찰한 결과 |
| --- | --- |
| 로컬·SSH·Docker 패널 | 240~520px 폭에서 탭과 필터 버튼의 좌우 경계를 검사했다. SSH·Docker는 480px 창의 겹침 패널, 일반 창의 터미널 포커스와 숨김 복원까지 통과했다. |
| 원격 알림 | 격리된 SSH 서버와 Docker에서 연결이 다른 알림의 이동 거부, 그룹별 읽음, 대화 재개와 기존 터미널 재사용을 확인했다. |
| 파일과 HTML | 세 환경에서 8MB 한도를 초과한 파일의 설정 팝오버를 열고 16MB로 올려 미리보기를 확인했다. 파일 내 일치 강조와 HTML 오류 안내도 검사했다. |
| 대기열 | 세 환경에서 한·영 6개 폭의 버튼 위치와 줄임표를 확인했다. SSH·Docker에서는 실제 터미널로 세 줄 입력을 전송하고 대기열이 비는 것까지 확인했다. |
| 팝오버와 메뉴 | 환경별 팝오버 18개 조건, 크기 변경과 Esc, 터미널 메뉴 아이콘과 단축키를 확인했다. |
| 자동화 범위 | 렌더러 관련 단위 테스트 105개를 통과했다. 실제 사용자 서버나 기존 설치 환경에 덮어쓰는 업데이트는 실행하지 않았다. |

## 재검증 경로

- `tests/panel-parity-ui.cjs`는 `error-notifications-ui.cjs`와 `remote-path-links-ui.cjs`에 `--panel-parity`를 주면 실행된다. 탭과 컨트롤 경계, 패널 폭 조절, 단축키, 원격 터미널 포커스, 숨김·복원을 확인한다.
- `remote-path-links-ui.cjs --notification-restore`는 다른 연결로 잘못 이동하지 않는지, 그룹별 읽음이 다른 그룹에 영향을 주지 않는지, 기존 대화가 중복 실행되지 않는지 검사한다.
- `composer-width-ui.cjs`는 한·영 180, 240, 340, 420, 620, 840px에서 미리보기 줄임표와 버튼 클릭 영역을 확인한다.
- `workspace-viewer.cjs`와 `remote-path-links-ui.cjs`는 파일 경로 이동과 미리보기 검색을 검사한다. 모든 테스트 경로는 `apps/desktop-tauri` 기준이다.
