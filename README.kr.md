# WinCMux

![WinCMux — 터미널 앞에 모인 윈도우 캐릭터와 AI 에이전트 둘](assets/readme/wincmux.png)

**[Windows x64 다운로드](https://github.com/sungreong/wincmux/releases/latest)** · [기능 안내](docs/features.kr.md) · [English](README.md) · [변경 이력](CHANGELOG.kr.md) · [Windows 빌드](https://github.com/sungreong/wincmux/actions/workflows/windows-ci.yml)

WinCMux는 **여러 터미널과 AI 에이전트를 한곳에서 관리하는 Windows 앱**입니다. 로컬 PC, SSH 서버, Docker 컨테이너에서 작업하고, 입력이 필요한 터미널이나 완료된 작업을 팀 보기에서 바로 찾을 수 있습니다.

| 하려는 일 | 바로 가기 |
| --- | --- |
| 에이전트, 개발 서버, 테스트를 나란히 실행하기 | [시작하기](#시작하기) · [창과 터미널](docs/features.kr.md#창과-터미널) |
| 선택한 출력이나 코드를 에이전트에게 묻기 | [질문을 보내는 방법](#질문을-보내는-방법) |
| 요약·리뷰·인계를 한 번에 요청하기 | [빠른 요청](docs/features.kr.md#빠른-요청과-내장-스킬) |
| 끝난 작업이나 승인 대기 터미널 찾기 | [팀 보기](#팀-보기) |
| 스크린샷을 보여 주며 질문하기 | [이미지 보내기](#이미지-보내기) |
| SSH 서버나 Docker에서 작업하기 | [SSH와 Docker](#ssh와-docker) · [계정](docs/features.kr.md#실행-환경과-계정) |
| 파일, Git 변경, 호출 위치 확인하기 | [파일과 Git](#파일과-git) · [MCP와 CodeGraph](#mcp) |
| 작업을 잃지 않고 업데이트하기 | [창 닫기와 업데이트](#창-닫기와-업데이트) |

모든 기능, 단축키, 업데이트 주의사항은 **[기능 안내](docs/features.kr.md)**에 정리했습니다. 직접 빌드하려면 [개발과 빌드](#개발과-빌드)를 참고하세요.

## 시작하기

1. **[WinCMux 0.2.311 설치 파일](https://github.com/sungreong/wincmux/releases/download/v0.2.311/WinCMux-0.2.311-x64-setup.exe)**을 내려받아 실행합니다. [SHA-256](https://github.com/sungreong/wincmux/releases/download/v0.2.311/WinCMux-0.2.311-x64-setup.exe.sha256) · [업데이트 전 확인 사항](https://github.com/sungreong/wincmux/releases/tag/v0.2.311)
2. 왼쪽 **워크스페이스 추가**에서 프로젝트 폴더를 선택합니다. 빈 터미널에서 PowerShell, Codex CLI, Claude Code 또는 Cursor를 실행합니다.
3. 터미널을 분할해 한쪽에서 개발 서버를 실행하고 다른 쪽에서 테스트를 돌려 보세요. 각 터미널의 작업과 입력 초안은 따로 유지됩니다.

![Atlas Web 프로젝트에서 왼쪽은 개발 서버, 오른쪽은 테스트 결과를 표시하는 분할 터미널](assets/readme/terminal-ko.png)

*WinCMux 0.2.294에서 예제 프로젝트와 샘플 출력으로 촬영한 화면입니다.*

앱 자체는 Node.js 없이 실행됩니다. 에이전트는 사용할 환경에 해당 CLI를 설치하고 로그인해야 합니다. **화면 설정**에서 언어와 글꼴 크기를 바꿀 수 있습니다.

### 작업 창과 입력창 분리하기

- **선택한 펜을 새 창으로 이동**을 누르면 실행 중인 터미널을 다른 모니터로 옮길 수 있습니다. 그룹 전체를 옮기려면 **그룹을 새 창으로 이동**을 선택하세요.
- 긴 질문을 작성할 때는 입력창의 **독립 창으로 분리** 버튼을 누르세요. 작성 중인 초안은 그대로 유지되며 다시 하단에 붙일 수 있습니다.
- 터미널 출력이나 파일 뷰어에서 코드를 선택해 에이전트 초안에 추가하세요. 에이전트가 여럿이면 이름, 그룹, 에이전트, 번호로 찾을 수 있습니다. 기존 초안과 첨부 파일은 유지되고 직접 전송하기 전까지 보내지 않습니다. [선택 전달 자세히](docs/features.kr.md#입력과-전송)

### 질문을 보내는 방법

| 하려는 일 | 방법 |
| --- | --- |
| 지금 질문하거나 다음 순서에 보내기 | 하단 입력창에서 **Ctrl+Enter**. 에이전트가 작업 중이면 해당 터미널의 대기열에 추가됩니다. |
| 전송 전에 터미널에서 수정하기 | **삽입만**을 누르고 내용을 확인한 뒤 Enter를 누릅니다. |
| 다음 작업 예약하기 | **후속 입력 예약**에서 현재 작업이 끝난 뒤 또는 지정한 시각 이후를 선택합니다. |
| 요약·리뷰·인계 받기 | **입력 옵션 → 빠른 요청**을 엽니다. |
| 작업 완료나 승인 요청 확인하기 | 상단 종 아이콘이나 Windows 알림에서 해당 터미널로 이동합니다. |

**빠른 요청 예시:** 회의에서 돌아와 Claude Code, Codex 또는 Cursor 터미널에서 **작업 요약 → 요청 전송**을 누르세요. 에이전트가 완료한 일과 남은 결정을 정리하고, 작성 중이던 초안은 그대로 남습니다. **초안에 추가**를 누르면 지침을 초안 끝에 붙여 먼저 고칠 수 있습니다. [여섯 가지 빠른 요청](docs/features.kr.md#빠른-요청과-내장-스킬)

일반 셸에서는 **Ctrl+Enter**로 명령을 바로 실행합니다. 에이전트 훅을 연결하면 완료 신호를 우선 사용합니다. [작업 감지와 전송 조건](docs/agent-hooks.md)

## 팀 보기

**전체 작업**은 여러 프로젝트에서 답변을 기다리거나 완료된 작업을 한 목록에 보여 줍니다. **워크스페이스 카드**를 누르고 프로젝트를 선택하면 그룹별 터미널을 볼 수 있습니다.

![팀 보기에서 입력을 기다리는 API 작업, 진행 중인 웹 작업, 완료된 테스트를 한눈에 확인하는 화면](assets/readme/team-ko.png)

탭 오른쪽의 **한 줄·두 줄·세 줄 아이콘**으로 표시할 정보를 선택하세요. 마지막 선택은 다음 실행에도 유지됩니다.

| 보기 | 표시 내용 |
| --- | --- |
| 간략 | 터미널 이름과 상태를 한 줄로 표시 |
| 요약 | 이름과 상태 아래에 최근 작업이나 답변을 한 줄로 표시 |
| 상세 | 요청과 답변, 사용 도구, 시각, 기록과 메시지 버튼까지 표시 |

![팀 보기에서 한 줄, 두 줄, 세 줄 아이콘을 차례로 선택해 간략·요약·상세로 전환하는 모습](assets/readme/team-views-ko.gif)

간략·요약 보기에서 터미널 이름을 누르면 기록과 메시지가 열립니다. 오른쪽 터미널 아이콘을 누르면 작업 화면으로 돌아갑니다. [요약 보기 정지 화면](assets/readme/summary-ko.png)

## 이미지 보내기

1. 에이전트의 **메시지** 입력창에서 **이미지 첨부**로 여러 장을 고르거나, 캡처한 이미지를 **Ctrl+V**로 붙여넣습니다.
2. 썸네일을 눌러 **자르기**, **압축**, **그리기**를 선택합니다. **사본 저장**을 누르면 원본은 유지되고 전송할 첨부가 편집본으로 바뀝니다.
3. 질문을 적고 **Ctrl+Enter**를 누릅니다. 예를 들어 “표시한 테스트에서 빠진 예외 상황을 찾아줘”라고 요청할 수 있습니다.

![그리기 도구로 테스트 결과에 사각형과 화살표, 글자를 넣은 화면](assets/readme/markup-ko.png)

**썸네일의 ×는 첨부만 해제합니다.** 저장된 사본까지 지우려면 미리보기에서 **파일 삭제**를 선택하세요. 상단 클립 아이콘의 **입력 자료**에서 저장한 이미지와 긴 텍스트를 다시 찾을 수 있습니다.

<details>
<summary>파일 위치, 크기 제한, 일괄 압축과 단축키</summary>

- PNG, JPEG, WebP, GIF를 파일당 20 MiB까지 첨부할 수 있습니다. 파일은 대상 워크스페이스의 `.wincmux/input-assets/images/`에 날짜와 시각으로 시작하는 이름으로 저장됩니다. 긴 텍스트는 `.wincmux/input-assets/snippets/`에 저장됩니다.
- SSH에서는 서버 경로, Docker에서는 컨테이너 내부 경로가 CLI에 전달됩니다. CLI가 해당 이미지 파일을 읽을 수 있어야 합니다. 컨테이너를 삭제하면 볼륨에 보관하지 않은 파일도 사라집니다.
- **터미널 본문**에서 Ctrl+V는 이미지를 저장하고 경로를 입력합니다. **Ctrl+Shift+V**는 저장 전에 미리보기를 엽니다. 편집 후 **적용**을 눌러도 저장을 선택하기 전까지 파일을 만들지 않습니다.
- **압축 → 첨부 전체**로 여러 장을 한 번에 줄입니다. 가로·세로 비율은 원본, 1/2, 1/3, 1/4, 1/8 중에서, 형식은 WebP(90%, 80%, 65%) 또는 PNG 중에서 선택합니다. 각 변을 절반으로 줄이면 픽셀 수는 약 1/4이 됩니다. 실제 토큰 사용량은 모델에 따라 달라집니다.
- **그리기**에서 펜·형광펜·도형·화살표는 드래그하고, 체크·번호·글자는 클릭해 배치합니다. Ctrl+Z로 취소하고 Ctrl+Y로 다시 실행합니다. 편집본은 정지 이미지입니다.

</details>

## SSH와 Docker

| 작업 위치 | 여는 방법 |
| --- | --- |
| 로컬 PC | 워크스페이스에서 프로젝트 폴더를 엽니다. |
| SSH 서버 | **원격 SSH**에서 Windows OpenSSH 별칭을 선택하거나 호스트·사용자·포트를 입력하고 연결합니다. 처음 연결할 때 서버 관리자에게 받은 지문과 대조하세요. |
| 로컬 컨테이너 | **로컬 Docker**에서 실행 중인 Linux 컨테이너를 선택하고 폴더 아이콘으로 프로젝트를 엽니다. |
| SSH 서버의 컨테이너 | SSH 연결 후 **Docker 컨테이너 접속**에서 컨테이너와 내부 폴더를 고릅니다. 원격 계정에는 Docker 접근 권한이, 컨테이너에는 `sh`가 필요합니다. |

<details>
<summary>연결 저장, CLI 설치, 대화 재개</summary>

- SSH 별칭은 `%USERPROFILE%\.ssh\config`에서 읽습니다. 직접 입력한 연결은 **연결 테스트** 후 **Windows SSH에 저장**으로 등록합니다. **폴더 저장**으로 다음에 열 위치를 지정합니다.
- **+ Claude Code** 또는 **+ Codex**를 눌렀을 때 CLI가 없으면 설치 명령을 확인합니다. **셸에서 설치하기**는 선택한 서버나 컨테이너에서 실행됩니다.
- **대화 이력**에서 해당 환경에 저장된 대화를 찾아 재개할 수 있습니다. 원격 기록 조회에는 그 환경의 Python 3가 필요합니다.
- **Ctrl+Alt+P**로 터미널을 옮기고 **Ctrl+Alt+Q**로 선택한 터미널을 닫습니다. SSH에서 연 Docker 탭을 닫으면 그 탭의 터미널은 종료되고 컨테이너와 SSH 연결은 유지됩니다.

</details>

## 파일과 Git

**파일 보기**를 열면 터미널 옆에서 파일을 검색하고 코드, Markdown, 이미지를 확인할 수 있습니다. **Ctrl+F**로 현재 파일에서 검색합니다. **Git** 탭에서 스테이징한 변경, 작업 트리 변경, 추적하지 않는 파일을 구분해 확인합니다.

<details>
<summary>개발 서버 옆에서 TypeScript 파일 보기</summary>

![폴더 트리에서 routes.ts를 선택하고 터미널 옆에서 코드를 읽는 화면](assets/readme/files-ko.png)

**에이전트 자료** 탭에서는 프로젝트의 에이전트 지침과 설정 파일을 찾아 열고, 편집 가능한 파일을 저장할 수 있습니다.

</details>

## MCP

[공통 가이드](bridge/mcp/guide.ko.md)에 따라 `wincmux_mode`에서 groups → tools → describe → run 순으로 사용합니다. 설정이 바뀌면 refresh로 다시 확인합니다. 아래 표는 기존 호출 이름입니다.

상단 **MCP**에서 연결 명령을 복사해 MCP 클라이언트에 등록하세요. 로컬 MCP 서버는 Node.js로 실행되며 WinCMux가 실행 중이어야 합니다.

CodeGraph를 활성화한 프로젝트에서는 `code_search` 그룹의 `codegraph_lookup`으로 심볼 정의와 호출 위치를 찾을 수 있습니다. SSH·Docker에서 Claude Code 또는 Codex에 해당 패널에서만 쓸 임시 권한을 부여하려면 [MCP로 시작하기와 문제 해결](docs/features.kr.md#sshdocker에서-mcp로-시작하기) 및 [원격 MCP 가이드](bridge/mcp/guide.ko.md)를 확인하세요.

| 목적 | 도구와 인자 |
| --- | --- |
| 도구 목록과 이미지 업로드 예시 확인 | `wincmux_help({})` · `wincmux_help({"tool":"upload_images"})` |
| 이름으로 스킬 설명과 본문 조회 | `wincmux_help({"skill_name":"demo"})` |
| 로컬·SSH·Docker 터미널 찾기 | `wincmux_list_terminals({"scope":"all"})` |
| 특정 터미널에 이미지 전달 | 같은 터미널의 `workspace_id`, `pane_id`, `session_id`를 `wincmux_upload_images`에 전달합니다. |

기본 동작은 저장(`save`)입니다. `insert`는 경로와 질문을 입력하고, `submit`은 지원하는 에이전트에 전송을 예약합니다. 일반 세션 제어와 창 캡처는 로컬에서 지원합니다. [MCP 연결과 도구 안내](bridge/mcp/README.md)

## 창 닫기와 업데이트

- **창만 닫기**를 선택하면 로컬 셸, 에이전트, 개발 서버가 백그라운드에서 계속 실행됩니다. 앱을 다시 열면 기존 터미널에 연결됩니다.
- **완전히 종료**는 로컬 터미널과 하위 프로세스를 종료합니다. 업데이트나 제거 전에는 작업을 저장하고 완전히 종료하세요.
- SSH·Docker 세션은 각 작업공간 창에서 관리됩니다. PC 재부팅이나 로그아웃 후에는 실행 중이던 프로세스가 복원되지 않습니다.
- 0.2.310보다 낮은 버전에서 업데이트하면 데이터베이스가 v26으로 갱신됩니다. 설치 파일에는 코드 서명이 없습니다. [업데이트 전 확인 사항](docs/features.kr.md#종료와-업데이트)

## 개발과 빌드

Windows에 Node.js 20 이상, Rust MSVC와 rustfmt, Visual Studio C++ Build Tools, WebView2를 설치합니다.

```powershell
npm ci
npm run dev
```

개발 서버를 종료하고 `where.exe node`로 시스템 Node.js 20이 에이전트에 포함된 Node.js보다 먼저 나오는지 확인합니다. CI와 같은 환경에서 다음 명령을 실행하세요.

```powershell
npm run lint
npm test
npm run test:mcp
npm run package:win
npm run test:ui
npm run test:runtime
npm run test:lifecycle
```

설치 파일, SHA-256 체크섬, `latest.json`은 `artifacts/installers/`에서 확인할 수 있습니다. 로컬 데이터베이스 경로는 `%APPDATA%\WinCMux-Tauri\wincmux.db`입니다.

[아키텍처](docs/architecture.md) · [기능 안내](docs/features.kr.md) · [JSON-RPC](bridge/README.md) · [UI 가이드](UI-GUIDE.md) · [백그라운드 실행 검증](docs/background-core-evaluation.md) · [성능 측정](docs/evaluation.md) · [참고 자료](docs/references.md)

[![윈도우 캐릭터와 두 AI 에이전트가 함께 코딩하는 WinCMux 배너. 클릭하면 정지 이미지가 열립니다.](assets/readme/mascots.gif)](assets/readme/mascots.png)
