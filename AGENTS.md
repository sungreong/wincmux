# AGENTS.md

- WinCMux MCP를 쓰는 모든 스킬과 에이전트는 [공통 가이드](bridge/mcp/guide.ko.md)와 [wincmux-mode](bridge/mcp/skills/wincmux-mode/SKILL.md)를 따릅니다. `wincmux_mode`에서 groups → tools → describe → run 순으로 확인하고 실행 결과를 다시 조회합니다. 권한이나 대상이 바뀌면 refresh 후 재확인합니다. 새 도구는 그룹, 스키마, 도움말, 검증을 함께 등록합니다.
- 계정을 지원하는 모든 에이전트에 위임할 때 같은 워크스페이스의 선택 계정과 작업 상태를 먼저 확인합니다. 외부 CLI의 인증 오류만으로 WinCMux 계정이 로그아웃됐다고 판단하지 않습니다. [공통 프로필 선택과 인증 실패](bridge/mcp/guide.ko.md#공통-프로필-선택과-인증-실패)를 따릅니다.

- 기능을 설계하거나 변경할 때 [WinCMux 제품 철학](docs/product-philosophy.ko.md)을 참고합니다. 사용자의 작업 방식과 선택권을 존중하고 반복되는 조작을 줄입니다.
- 사용자에게 보이는 기능명, 창 제목, 메뉴, 버튼, 설정, 안내 문구를 만들거나 변경할 때 [wincmux-ui-naming](.agents/skills/wincmux-ui-naming/SKILL.md)을 적용합니다. [공통 용어표](docs/ui-naming.ko.md)에서 같은 동작을 먼저 찾고 새 개념은 용어표에 함께 기록합니다.

- 코드 작성 시 한 번에 추가하는 코드는 1000줄 미만으로 유지합니다.
- WinCMux 버전은 **2.9.999를 절대 초과하지 않습니다**. 2.10.0 이상이나 3.0.0 이상으로 올리지 않습니다.
- 2.9 계열에서 버전을 올릴 때는 세 번째 숫자만 증가시키며 최대값은 `2.9.999`입니다. 상한에 도달하면 버전을 유지합니다.
- 버전을 변경할 때 `package.json`, `package-lock.json`, Tauri 설정, Cargo 매니페스트·잠금 파일, MCP 서버의 기본 버전을 같은 값으로 맞춥니다.
- Windows 설치 마법사, 앱 목록, 바로가기, 기본 창 제목에는 제품명 `WinCMux`만 사용합니다. 설치 파일명은 `WinCMux-<버전>-x64-setup.exe`로 배포하며 제품명에 `Tauri`를 붙이지 않습니다. 업데이트 시 기존 설치 경로와 MCP 연결을 유지합니다.
- Windows 설치 프로그램은 항상 저장소 루트의 `artifacts/installers/`에서 버전별로 관리합니다. `npm run package:win`으로 빌드한 뒤 이 폴더의 설치 파일과 `.sha256`, `latest.json`의 버전·파일명·크기·해시가 일치하는지 확인합니다. 설치·검증·배포와 사용자 안내에는 이 폴더의 파일을 사용합니다. 기능별 폴더에는 테스트 로그와 화면 캡처만 보관하고 기존 버전은 임의로 삭제하지 않습니다.
- UI를 추가하거나 수정할 때 먼저 루트의 `UI-GUIDE.md`를 읽고, 로컬·SSH·Docker 화면에 해당하는 공통 패턴과 검증 기준을 적용합니다.
- 도구를 확장할 때는 화면과 비즈니스 로직은 공통으로 유지하고, 도구별 API·CLI·출력 해석은 교체 가능한 어댑터로 분리합니다. 사용량 조회는 `docs/account-selection/account-selection.md`의 공통 응답과 검증 기준을 따릅니다.
