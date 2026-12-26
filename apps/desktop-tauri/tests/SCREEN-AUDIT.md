# WinCMux 화면 검사

저장소 루트의 PowerShell에서 실행한다. Node.js 20 이상과 WebView2, Python, 빌드된 Windows 릴리스가 필요하다. 화면을 변경했다면 먼저 `npm run build` 또는 `npm run package:win`으로 릴리스를 갱신한다. 검사 도중 같은 경로에서 다시 빌드하지 않는다.

| 명령 | 범위 |
|---|---|
| `npm run check:screens` | 실행 파일 없이 소스 진입점과 탐지 규칙 검사. lint에도 포함 |
| `npm run test:screens:all` | 기본 23건, 확장 16건, 별도 창 등 8건. 원격 검사 포함 |
| `npm run test:screens -- --windows` | 기본 검사에 별도 창 등 8건 추가. 원격 검사는 --remote 필요 |
| `npm run test:screens` | 기본 화면 검사. 실제 SSH·Docker 연결은 SKIP으로 표시 |
| `npm run test:screens -- --remote` | 기본 검사와 임시 컨테이너를 통한 Docker·SSH 접속 검사 |
| `npm run test:screens -- --extended --remote` | 기본 23건과 분리 창, 창 관리, 계정, 입력 자료, 기록, 뷰어 등 확장 16건 |
| `npm run test:screens -- terminal-management-ui error-notifications-ui-history-layout` | 터미널 메뉴와 알림 기록만 다시 검사 |
| `npm run test:screens -- --list` | 선택 가능한 검사 ID |
| `npm run test:screens -- screen-flows team-view-ui-empty-return-dormant` | 지정한 두 항목만 재검사 |

## 결과 해석

[화면별 검토표](../../../docs/ui-screen-checklist.ko.md)로 기본 검사 밖의 보조 창과 하위 메뉴를 함께 확인합니다. `layout-audit-ui/run.log`의 `dialogs`에는 환경별로 실제 열어 본 대화상자가 표시됩니다.

별도 Cargo 빌드를 검사할 때는 `WINCMUX_SCREEN_TARGET_DIR`에 `release`의 상위 폴더를 지정합니다. 전체 검사와 개별 검사 모두 해당 경로의 실행 파일을 사용합니다. 결과의 `results.json`에서 실행 경로와 해시를 확인할 수 있습니다.

### 누락 방지 절차

1. `node apps/desktop-tauri/tests/screen-inventory.cjs --list`로 파일과 줄 번호를 확인합니다. HTML·스크립트·Rust·Tauri 설정·설치 스크립트를 검색합니다. 한 화면이 여러 번 집계될 수 있으며 새 종류의 동적 UI나 같은 개수로 교체된 호출은 놓칠 수 있습니다.
2. 추가·삭제된 경로를 검토표와 대조하고 관련 실행 검사나 수동 절차를 추가합니다. 검토 후에만 `node apps/desktop-tauri/tests/screen-inventory.cjs --record-reviewed`로 기준을 갱신하고 `screen-inventory.json`의 변경 내역을 확인합니다.
3. `npm run check:screens`와 변경된 화면 검사를 실행합니다. 소스 목록에 차이가 남으면 화면 검사도 실패합니다. 결과 폴더의 `inventory.json`에서 위치와 차이를 확인합니다. 특정 ID를 지정하지 않으면 생략된 검사도 SKIP과 사유로 표시합니다.
4. 전체 검사 전 아래 원격 조건을 준비합니다. Vite 검사는 Vite가 설치된 별도 테스트 프로젝트의 node_modules 절대 경로를 `WINCMUX_VITE_FIXTURE_MODULES`에 설정합니다. 미설정 시 SKIP입니다. 운영체제 창은 검토표에 따라 별도로 기록합니다.

- 실행 때마다 저장소의 `artifacts/screen-audit` 아래 UTC 시각 폴더에 결과가 쌓인다. `report.md`에 항목별 통과 여부, 로그, 캡처 링크가 있다. `results.json`에 실행 파일 SHA-256과 소요 시간이 기록된다. 패키지 버전은 현재 소스의 값이다.
- 각 항목을 순서대로 실행한다. 실패한 항목은 FAIL로 남기고 다음 항목을 계속한다. 하나라도 실패하면 종료 코드가 1이다. 실행 중단 시 PENDING은 미확인이다.
- `screen-flows`는 1280×800 한국어, 800×550 한국어, 1024×680 영어 환경에서 실제 버튼 중앙을 클릭한다. 창 열기와 닫기, 터미널 복귀, 겹침, 가로 넘침, 버튼 이름을 확인한다. 항목별 결과는 `checks.md`에 기록한다. 800px 화면과 실패한 화면을 캡처한다. 다른 테스트는 캡처를 지원하는 경우에만 이미지를 남긴다.
- `layout-audit-ui`는 로컬·SSH·Docker 화면의 대화상자를 열어 크기를 검사한다. 원격 연결이나 모든 버튼의 기능을 보증하지 않는다. 별도 동작 검사의 로그에서 확인 범위를 점검한다.
- `--remote`는 PowerShell 7, 실행 중인 Docker와 로컬 이미지 `wincmux-team-ssh-fixture:168`이 필요하다. localhost의 임시 포트와 테스트 키, 모의 Claude를 사용한다. 이미지가 없으면 실패로 기록한다.
- 실행 중인 사용자의 앱 프로필이나 실제 계정으로 메시지를 보내지 않는다. 모델 응답 품질, 실제 사내 서버 권한, 설치·업데이트, 운영체제 권한 창은 대상에서 제외한다.
