# WinCMux CLI 어댑터 적용 현황

0.2.235에서 Claude Code와 Codex의 공통 처리와 CLI별 처리를 분리했다. 0.2.236에서 같은 경로로 Gemini CLI를 연결했다. [검토 문서](agent-provider-extension-review.md)와 [모듈 계획](agent-provider-module-plan.md)은 변경 전의 조사와 목표를 담고 있다.

0.2.238부터 현재 코어 경로와 훅 매처를 검사한다. [기존 프로젝트의 훅 복구 방법](agent-provider-p0.md)을 참고한다.

## 0.2.239 동작 범위

Gemini CLI를 일시적으로 비활성화했다. 0.2.238 설치본에는 이 변경이 없다. 로컬·SSH·Docker 화면, 코어 RPC와 MCP가 같은 카탈로그의 `uiEnabled: false`를 사용한다.

- 실행 카드와 빠른 명령 도구, 설치 확인과 안내, 프로젝트 훅 등록과 설정 복사, 대화 목록과 재개를 막는다. MCP의 일반·그룹 터미널 실행 도구에서도 Gemini를 제외한다.
- 저장한 실행 항목과 기본값은 다른 항목을 편집할 때도 보존한다. 대화 원본과 기존 프로젝트 훅 파일을 삭제하지 않는다. 현재 터미널, 기존 훅 이벤트와 사용자가 셸에서 직접 실행한 CLI의 상태 감지는 유지한다. 일반 셸 입력과 임의 스크립트 실행을 통제하는 기능은 아니다.
- 원격에서 훅이 활성화되면 시작 화면 또는 완료 훅과 빈 입력창을 확인하고 마지막 출력 후 1.5초 이상 기다린다. 붙여넣기와 Enter 사이에 승인 요청이나 세션 변경이 오면 자동 제출을 취소한다. 제출 후에는 다음 입력 훅 전에 도착한 중복 완료 신호를 무시한다. 수동 즉시 전송은 별도 동작이다.
- 다시 켜기 전 B1·B2·B4·N6을 검증한다. Windows 실 CLI의 훅 실행, 알림 필드, UUID 재개와 Python 3 없는 원격에서 승인 대기 감지를 확인한 후 카탈로그를 갱신하고 앱과 MCP를 함께 다시 빌드한다.

## 사용 방법

1. 대상 환경에서 CLI 설치와 로그인을 마친다. 로컬, SSH 서버, Docker 컨테이너의 설치와 로그인 상태는 독립적이다.
2. 빈 터미널의 실행 카드나 원격 작업환경의 실행 버튼에서 도구를 선택한다. 기존 셸에 명령을 직접 입력해도 된다. 직접 입력하면 실행 버튼에서 제공하는 훅 등록 안내를 거치지 않는다.
3. 작업 상태와 요약을 받으려면 프로젝트에 훅을 등록하고 CLI에서 등록 내용을 확인한다. 이미 실행 중이면 새 세션을 연다. 등록하면 요청과 최종 응답의 첫 줄이 WinCMux 작업 현황에 표시될 수 있다.
4. 대화 이력에서 도구로 필터링하고 대화를 선택한다. Gemini 이력은 표시하지 않는다.

| 기능 | Claude Code | Codex | Gemini CLI |
| --- | --- | --- | --- |
| 실행 및 후속 입력 | 지원 | 지원 | 새 실행 비활성 (0.2.239) |
| 프로젝트 훅 | `.claude/settings.local.json` | `.codex/hooks.json` | 새 등록 비활성, 기존 이벤트 수신 |
| 대화 재개 | `claude --resume ID` | `codex resume ID` | 목록·재개 비활성 |
| 계정 | WinCMux 프로필 또는 환경 | WinCMux 프로필 또는 환경 | 프로필 미제공 |
| 명령·스킬 빠른 목록 | 지원 | 지원 | 숨김 |

비활성화 전 Gemini 이력 조회는 `GEMINI_CLI_HOME` 또는 사용자 홈 아래의 `.gemini/tmp/<프로젝트>/chats/session-*.jsonl`을 대상으로 한다. 상위 프로젝트 디렉터리의 `.project_root`로 범위를 확인한다. 초기 환경 설명은 제목에서 제외한다. 프로젝트 표식이 없는 기록과 이전 JSON 형식은 목록에서 제외한다. 원본을 변경하지 않는다.

## 이전 버전의 Windows Gemini 설치 동작 (0.2.237~0.2.238)

0.2.237부터 로컬 Gemini 실행 카드와 대화 재개는 훅 등록 전에 새 터미널의 PATH에서 Gemini 실행 파일을 찾는다. 직접 지정한 경로와 셸에서 직접 입력한 명령은 이 검사를 거치지 않는다.

- Gemini가 없으면 **명령어 복사**로 `npm.cmd install -g @google/gemini-cli`를 복사하거나 **터미널에서 설치**로 빈 터미널에서 실행한다. 설치 결과를 확인한 후 Gemini를 다시 선택한다.
- Node.js 또는 npm이 없으면 먼저 WinGet으로 Node.js LTS를 설치하도록 안내한다. WinGet도 없으면 [Node.js 다운로드 페이지](https://nodejs.org/)에서 설치한 후 WinCMux를 다시 시작한다.
- 이미 설치한 CLI를 찾지 못하면 PowerShell에서 `Get-Command gemini -All`과 `npm.cmd prefix -g`로 실행 파일과 전역 설치 경로를 확인한다. 전역 설치 폴더가 사용자 PATH에 포함됐는지 확인한다.
- MCP 실행 요청에서는 설치 명령을 오류 메시지에 포함한다. 자동으로 설치하거나 프로젝트 훅을 추가하지 않는다.

## 구현 경계

이 구조는 빌드에 포함하는 어댑터 방식이다. 아래 경로는 `apps/desktop-tauri` 기준이다.

- `src-tauri/runtime/src/providers/catalog.json`에 도구 ID, 표시명, 훅 경로와 이벤트, 실행과 재개, 계정 및 빠른 목록 지원 여부가 있다. Rust에서 읽고 UI 빌드가 두 화면에 같은 목록을 제공한다.
- `providers/{claude,codex,gemini}.rs`와 각 `*_sessions.rs`가 CLI별 동작과 로컬 이력 형식을 처리한다. Gemini의 BeforeAgent, AfterTool, AfterAgent는 각각 공통 입력 전송, 도구 완료, 작업 완료 신호로 변환된다. Notification 중 ToolPermission만 승인 대기로 처리한다.
- `detector.rs`와 `followups.rs`가 상태 전환과 대기열을 처리한다. 훅을 받지 못하면 터미널 출력과 입력창을 이용해 추정한다. Gemini의 Ready 제목만으로 작업 완료를 확정하지 않는다.
- 로컬 훅은 `hook_config.rs`와 런타임의 `main.rs`, 원격 훅은 `src-tauri/src/remote_hooks.rs`를 거친다. 원격에서 명령 실행과 이력 조회는 각각 `remote_agent.rs`와 `remote_conversations.py`가 담당한다.

새 CLI를 추가할 때는 목록 등록 외에 이벤트 변환, 입력 가능 상태 판정, 이력 형식, 원격 실행 명령을 확인한다. 설치·로그인과 계정 프로필, 데스크톱 앱 링크는 해당 CLI가 지원할 때만 구현한다. 설치본의 `mcp/server.cjs`는 함께 배포한 `mcp/catalog.json`에서 실행 허용 목록을 구성한다.

## 회귀 검증

저장소 루트에서 `npm test`로 기본 검사를 실행한다. `npm run test:runtime`, `npm run test:mcp`, `npm run test:remote-conversations`로 프로세스 연결, 순서 보장, 원격 이력 조회를 확인한다. `npm run package:win`으로 설치 파일을 만든 뒤 격리된 데이터 폴더에서 런처, 대화 이력, 훅 수신을 확인한다. 원격 훅 UI 테스트는 프로젝트 설정과 모의 CLI를 생성하므로 폐기할 수 있는 테스트 컨테이너를 사용한다.

### 0.2.239 검증 결과

- 기본 검사 164개 통과 (JavaScript 43, Rust 런타임 77, 데스크톱 44). 추가로 로컬 훅 통합 10개, MCP 서버와 원격 대화 스캐너 각 1개 통과.
- Windows x64 설치 파일에서 추출한 앱으로 격리된 로컬 실행·Gemini 차단·대화 이력·한영 전환·Docker 훅 검사 5종 통과. 테스트용 대화 원본이 보존되는지 확인했다. 원격 후속 입력은 모의 터미널과 훅 이벤트로 검증했다. 실제 SSH 서버와 외부 CLI 계정, 사용자 설치본 업그레이드는 검증하지 않았다.
- 설치 파일에 포함된 코어, 캡처 도구, MCP 서버와 카탈로그가 빌드 원본과 일치했다. 데스크톱 실행 파일은 NSIS 유형 표시만 달랐다. 동봉한 MCP 서버의 일반·그룹 실행 도구는 PowerShell, Claude, Codex만 제시했다.
