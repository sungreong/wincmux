# WinCMux 화면별 검토표

화면 작업을 시작할 때 이 표를 실행 기록에 복사합니다. 새 화면을 추가하면 진입 경로와 검증 방법도 이 표에 추가합니다. 각 행에서 문제가 생기면 창 크기, 언어, 재현 순서, 수정 위치, 재검사 결과를 남깁니다.

## 공통 확인 순서

1. `renderer`의 HTML 진입점, 동적으로 생성하는 창, 메뉴와 대화상자를 이전 목록과 대조합니다. 앱 시작 후 만들어지는 화면도 포함합니다.
2. [UI 가이드](../UI-GUIDE.md)와 [용어 기준](ui-naming.ko.md)을 적용합니다. [실행 방법](../apps/desktop-tauri/tests/SCREEN-AUDIT.md)에 따라 숨김 창과 임시 프로필을 사용합니다.
3. 한국어와 영어에서 긴 이름, 빈 목록, 한 항목, 여러 페이지, 로딩, 오류, 재시도를 확인합니다. 가로가 넓으면 한 줄로 정렬하고 좁으면 보조 정보부터 다음 줄로 내립니다. 행 중앙과 모서리 잘림, 키보드 포커스, 아이콘 이름도 확인합니다.
4. 각 화면을 여는 버튼, 실제 동작, 취소와 Esc, 원래 화면으로 복귀를 순서대로 확인합니다. 닫기·숨기기·종료·삭제는 적용 대상과 결과를 점검합니다.
5. 실행 파일, 모의 데이터, 배치만 확인, 코드만 확인, 미검증을 구분합니다. 실패한 항목은 원인을 기록하고 수정한 뒤 같은 조건에서 다시 실행합니다. 이전 빌드와 최신 빌드 결과는 나눠 기록합니다.

## 진입 경로와 회귀 검사

| 화면 | 빠뜨리기 쉬운 동작 | 검사 파일 또는 실행 항목 |
|---|---|---|
| 로컬 시작·도구 모음 | 왼쪽·오른쪽 패널, 언어, 축소, 입력창 분리 | screen-flows, i18n-ui |
| 작업공간 목록 | 추가·중복·필터·정렬·즐겨찾기·복제·그룹. 검색 결과 0건에서 필터 초기화, 마지막 즐겨찾기 해제 후 검색창 복귀 확인 | workspace-sidebar, --clone, --groups |
| 작업공간 정보 | 경로·설명·바로가기·변경 비교·테마·Tab 이동·Esc 복귀 | screen-flows, workspace-viewer, workspace-sidebar --appearance |
| 터미널 시작 | 도구 설정·프로필·빈칸·종료 후 복원 | launchers, terminal-renderer-ui |
| 터미널 헤더 | 더보기·고정 설정·검색·닫기·마지막 칸. 좁은 터미널에서 로컬 미확인 수 변경 및 0건 제거, SSH·Docker 실행 대상과 긴 이름 줄바꿈, Esc 복귀 확인. 420·330·255px 경계에서 접근성 트리 별도 확인 | pane-menu-ui, terminal-management-ui, remote-path-links-ui --pane-menu, 수동 접근성 검사 |
| 터미널 배치 | 분할·이동·숨김·복원·관리창·다중 선택 | terminal-management-ui, remote-pane-layout-ui |
| 팀 보기 | 카드·표·목록·확대·필터·타임라인·대기열. 검색 제출과 필터 초기화 후 포커스, 실시간 갱신 중 검색어 유지 확인 | team-view-ui, team-view-ui --live-scope, screen-remote |
| 입력창 | 한글·붙여넣기·명령·스킬·확대·전송. 플로팅 검색에서 한영 최소 크기·재시도·키보드 선택·포커스 복귀 확인 | composer-width-ui, local-shell-composer-ui, followups --floating-tools |
| 분리 입력창 | 대상 전환·고정·초안·재결합 | floating-input-ui |
| 후속 입력 | 대기·실패·복원·취소·중복 전송. 플로팅 대기열에서 즉시 전송 경고·일시 정지 후 포커스·초안 보호 확인 | layout-audit-ui, followups, followups --floating-tools |
| 입력 자료 | 이름·경로 검색, 결과 없음, 검색 중 전체 삭제 차단, 한글 조합·Esc, 새로고침 후 제목 보존, 삭제 후 이웃 항목 포커스, 상세·이미지 확대·텍스트 추가 | workspace-images-ui, input-assets-ui, remote-path-links-ui --images |
| 첨부 이미지 | 같은 이름의 파일을 두 장 추가하고 순번과 첨부 해제 버튼을 확인한다. 언어를 바꾼 뒤 미리보기를 닫으면 원래 썸네일로, 첨부를 해제하면 이웃 썸네일로 포커스가 돌아간다. 저장된 파일 삭제는 별도 확인을 거친다. | floating-input-ui --images, workspace-images-ui, remote-path-links-ui --images --floating-images |
| 이미지 미리보기 | 같은 폭과 언어에서는 입력창 위치와 무관하게 편집 버튼 이름이 동일하게 보인다. 320×180에서 업로드 시각, 긴 해상도·용량과 파일 삭제를 한글·영문으로 확인한다. | floating-input-ui --images, image-markup-ui |
| 이미지 편집 | 자르기·주석·크기·되돌리기·저장. 좁은 화면에서 속성 팝오버 열기·Esc 닫기·넓은 화면 복귀 확인. 터미널 아래·대화상자·플로팅 입력창에서 같은 편집기 확인 | image-markup-ui, image-size-ui, floating-input-ui --images |
| 알림 | 상태·읽음·기간·검색·숨김·복원·오류. 긴 본문에 포커스를 둔 채 폭을 넓혔다 다시 줄여 접힘·펼침과 키보드 포커스, aria-expanded가 일치하는지 확인 | error-notifications-ui, notification-preview-ui, notification-restore-ui --summary, 수동 크기 조절 |
| 기록과 변경 내역 | 보관함·작업 재개·파일 비교·긴 내용 | history-layout-ui, input-history-task-ui, task-review-ui |
| 대화 | 이력·검색·즐겨찾기·재개·폴더 누락. 날짜 역순 안내와 같은 날짜로 정정 후 오류 해제 확인 | conversations, remote-conversations-ui |
| 예약 알림 | 생성·편집·제거·도구 한도 감지. 목록 갱신 시 제목 초안과 선택 유지, 취소·삭제 후 이웃 행 복귀 확인 | reminders |
| 파일 보기 | 트리·폴더 규칙·숨김·필터·검색·페이지 이동. 필터 해제 버튼 이름과 마지막 조건 제거 후 검색창 복귀 확인 | workspace-viewer, viewer-popovers-ui, team-view-ui |
| 미리보기와 편집 | 코드·Markdown·HTML·PDF·이미지·Git·외부 변경 | workspace-viewer, viewer-live-ui, focus-files |
| 설정 | 일반·렌더링·언어·단축키 도움말의 Tab 이동과 Esc 복귀·실행 도구. 640px 가로 탭은 좌우, 800px 세로 탭은 상하 이동 | screen-flows, terminal-renderer-ui |
| 명령·스킬 | 가져오기·그룹·출처·설치·연결·문서 | workspace-skills-ui, workspace-skill-import-ui |
| 계정 | 로그인 상태·사용량·기본값·실패·다중 프로필. 관리 메뉴 Esc 복귀와 다른 행 클릭 시 포커스 유지 | account-profiles-ui, account-profiles-ui --account-cache |
| MCP와 CodeGraph | 권한·도구·목록·필터·중복 이름·갱신·검색 | i18n-ui, codegraph-ui, codegraph-onboarding |
| SSH 연결 전 | 저장한 연결·검색·별칭·직접 입력·키 선택·테스트. 연결 실패 시 편집 중인 호스트 입력칸 유지 | layout-audit-ui, screen-remote, remote-path-links-ui --window-layout |
| SSH 인증 | 지문 확인·개인 키·인증 실패·대기 중 취소·재시도 | screen-remote, 모의 인증 응답 |
| Docker 연결 전 | 컨테이너 선택·검색·새로고침·긴 이미지명 | docker-picker-ui, layout-audit-ui |
| SSH·Docker 연결 후 | 폴더·환경 전환·터미널·팀·연결 해제 | remote-directory-ui, screen-remote |
| 독립 작업창 | 입력 대상·창 이동·파일 탐색·편집·닫기 | workspace-focus, focus-files |
| 창 관리 | 창 정렬·일괄 종료·배치 저장·복원 | workspace-focus --batch |

실제 운영 서버, 실계정 로그인, 운영체제 파일 선택기와 설치 마법사는 개별 검증 여부를 기록합니다. 빈 대화상자를 열어 위치만 측정한 경우에는 내부 기능 확인을 완료로 표시하지 않습니다.

## 공간과 정렬 측정

- [ ] 800×550 창에서 제목·경로·닫기 버튼은 한 줄, 작업 버튼 8개도 한 줄에 둡니다. 공간이 부족할 때 아이콘 이름과 설명은 키보드와 마우스로 확인할 수 있어야 합니다.
- [ ] 입력 자료를 연 상태에서 편집용 설명 영역은 접히고 목록과 미리보기가 확보한 높이를 기록합니다. 전체 삭제와 종료 문구는 유지합니다.
- [ ] 설정, MCP, 명령 관리, 대화, Git, 파일 뷰어와 원격 입력 자료에서 버튼과 SVG 중심 차이를 확인합니다. `layout-audit-ui`의 환경·언어·폭별 `*-controls.json`에 측정값을 남깁니다.
- [ ] 550px 높이 계정 목록에서 사용량 성공과 실패, 동작 버튼의 중심과 첫 행 위치를 확인합니다. 패널 폭 변경 시 글자와 포커스 표시가 잘리지 않아야 합니다.
- [ ] 분리 입력창에서 대상 상세 접기, 공통 이미지 미리보기, 편집 및 Esc 복귀를 각각 확인합니다. 집중 창의 작업공간·파일·창 목록 아이콘도 확인합니다.

## 한 줄씩 확인하는 세부 항목

- [ ] 작업공간 목록을 15개와 16개로 바꿔 페이지 표시 유무, 첫 페이지의 이전 버튼, 마지막 페이지의 다음 버튼을 확인합니다.
- [ ] 220·240·320px 폭에서 현재 페이지와 총개수, 이전·다음, 페이지 크기의 세로 중심 차이가 1px 이내인지 측정합니다.
- [ ] 이전·다음 아이콘은 같은 32px 버튼 안에서 선의 중심과 좌우 여백을 비교합니다. 비활성화해도 위치와 크기가 유지되어야 합니다.
- [ ] 15·30·50개 드롭다운의 글자와 화살표가 겹치지 않는지, 확대와 긴 번역에서 줄이 바뀌어도 잘리지 않는지 확인합니다.
- [ ] 목록 하단과 메모 상단의 구분선 양끝이 맞는지, 메모를 펼치고 접을 때 버튼과 경계가 겹치지 않는지 확인합니다.
- [ ] 대화 이력, 입력 기록, Git 목록의 페이지 이동 버튼도 같은 기준으로 확인합니다. Git 목록 폭 140px에서 양쪽 버튼에 접근할 수 있어야 합니다.
- [ ] 작업공간 정보에서 VS Code와 Git 각각 설치·미설치·확인 실패·재확인을 검사합니다. 관련 없는 도구는 계속 쓸 수 있어야 합니다.
- [ ] 그룹 우클릭과 Shift+F10에서 이름 변경, 즐겨찾기를 제외한 닫기, 전체 닫기, 그룹 삭제를 구분합니다. 기본 그룹 보호, 취소, 전체 닫기 전 개수, 빈 그룹, 삭제 후 숨긴 터미널과 실행 중인 세션의 기본 그룹 이동을 확인합니다.

## 매번 대조할 별도 창과 하위 메뉴

창이 같은 HTML을 사용해도 진입 경로별로 확인합니다. 각 경로에서 열기, 닫기 버튼의 가시성, Esc와 취소, 이전 위치로의 포커스 복귀, 다른 창에 미치는 영향을 기록합니다.

| 진입 경로 | 확인할 동작 | 검사 또는 수동 확인 |
|---|---|---|
| 기본 창과 SSH·Docker 연결 창 | 환경별 제목과 도구, 연결 전후 상태 | screen-flows, screen-remote |
| 독립 로컬 창 | 두 창의 전송 대상과 도구, 닫은 뒤 남은 창 | workspace-focus-desk, workspace-focus-desk-parity, selection-transfer-ui-desk |
| 독립 SSH·Docker 창 | 두 창의 명령 대상, 고정 동기화, 개별 닫기 | screen-remote-desk |
| 집중 창과 창 관리 보드 | 대상 전환, 이력과 비교, 정렬·복원 | workspace-focus-history, workspace-focus --batch |
| 분리 입력창 → 대상 상세 | 펼치기, 접기, 재결합 | floating-input-ui |
| 파일 뷰어 → 폴더 작업 | 세 환경의 한·영 전환, 원격 400×280 창과 780px 분할에서 스크롤·포커스 도달, 뷰어 폭 300px 닫기 버튼 | viewer-popovers-ui |
| 파일 뷰어 → Vite 미리보기 | 두 프로젝트, 재사용, 새로고침, 닫은 창의 포트만 해제 | workspace-viewer-web-preview |
| SSH → 저장한 연결 → 더보기 | 긴 별칭과 여러 항목, 메뉴 열고 닫기 | screen-remote 전용 SSH 창에서 17건 검색·열기·Esc 검사 |
| 원격 터미널 → 숨긴 터미널·입력창 | 목록 펼치기·닫기, 입력 대화상자 종료와 도킹 복귀 | screen-remote |
| 선택 영역 전송과 빠른 요청 | 입력 대상, 내장 스킬 선택 | selection-transfer-ui, builtin-skills-ui |
| 터미널 → Shift+우클릭 | 요청한 창에만 복사·붙여넣기 전달 | Rust 경로 단위 검사와 다중 창 수동 확인 |
| 폴더·이미지·SSH 키 선택, 로컬·원격 저장 | 필터, 경로, 취소 후 기존 선택 보존 | 운영체제에서 수동 확인 |
| 시작 실패·메인 창 종료·종료 실패 | 오류 설명, 취소 기본값, 복구 방법 | 격리 환경에서 수동 확인 |
| 트레이 숨김 창과 메뉴 | 다시 열기, 터미널 수, 종료 확인·취소·실패 | 격리 환경에서 수동 확인 |
| 설치·업데이트 마법사 | 실행 중 업데이트 차단과 재시도 안내 | 별도 설치 환경에서 수동 확인 |

검사 기록에는 담당자, 경로, 환경, 빌드, 확인 방식, 결과, 증거 위치와 남은 작업을 적습니다. 소스 대조, 자동 실행, 수동 확인은 별도로 표시합니다. CodeGraph의 호출 경로와 소스 검색을 함께 사용해 동적으로 조합되는 메뉴와 새 창 생성 함수도 찾습니다.
