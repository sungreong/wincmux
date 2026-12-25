# WinCMux CodeGraph 기능 테스트와 사용성 평가

2026-12-25 · Windows x64 · WinCMux 0.2.310 릴리스 빌드 · CodeGraph 0.9.9

**로컬에서 설치부터 첫 검색까지 검증했다.** 설정에서 워크스페이스의 전체 경로를 확인하고, 함수 이름을 입력해 첫 결과의 파일과 줄 번호를 확인할 수 있다. 에이전트가 실제로 검색했는지는 **상태 다시 확인 → 클라이언트별 최근 검색**에서 확인한다. [설정 안내](code-search-candidates.ko.md)

## 검토 범위

`better-interface`와 세부 스킬 7개로 워크스페이스 선택, 설치 확인, 인덱스 생성·갱신, 수동 테스트, MCP 검색 이력을 검토했다. Tauri WebView2, 일반 JavaScript, CSS 공통 토큰과 번역 카탈로그를 사용한다. 기준은 [UI 가이드](../UI-GUIDE.md), [제품 철학](product-philosophy.ko.md), [MCP 가이드](../bridge/mcp/guide.ko.md)다. 기존 설치본과 분리한 숨김 창을 사용했다.

| 영역 | 검토 대상 | 결과 |
|---|---|---|
| accessibility | 확인 창 초기 포커스, 입력 레이블, Enter 제출, 결과 알림, 포커스 복귀 | 1건 수정 |
| layout | 긴 경로, 중복 이름, 360px 너비의 결과 표시와 가로 넘침 | 2건 수정 |
| writing | 빈 결과의 의미와 재시도 안내 | 1건 수정 |
| typography | 줄 바꿈, 경과 시간의 고정폭 숫자, 정보 위계 | 추가 지적 없음 |
| colors | 어두운 테마의 포커스와 변경 상태 문구, 색상 외 구분 수단 | 추가 지적 없음 |
| ui | 설치 진행과 클라이언트별 최근 기록 | 2건 수정 |
| motion | 자동 애니메이션 여부, 초 단위 시간 갱신, 결과가 화면 밖일 때의 스크롤 | 추가 지적 없음 |

## 수정 결과

위치는 `apps/desktop-tauri/renderer/codegraph.js` 기준이다.

| 심각도 | 영역 | 위치 | 이전 동작 | 변경 후 | 영향 |
|---|---|---|---|---|---|
| HIGH | layout | 182행 | 같은 이름의 폴더에서 경로 뒷부분이 잘림 | 선택지에 마지막 두 폴더를 먼저 표시하고 아래에 전체 경로 표시 | 다른 프로젝트를 켤 위험 감소 |
| HIGH | writing | 113행 | main을 고정 검색하고 0건도 성공으로 표시 | 입력한 이름과 첫 파일·줄 표시, 0건이면 다른 함수명 제안 | 연결과 검색 결과를 구분 |
| MEDIUM | accessibility | 61행 | 설치·제거 확인 시 실행 버튼에 바로 포커스 | 취소에 먼저 포커스를 주고 다른 작업 버튼을 잠금 | Enter 연타로 인한 실행 방지 |
| MEDIUM | layout | 178행 | 좁은 창에서 결과가 아래로 밀림 | 포커스를 입력란으로 돌리고 결과까지 스크롤 | 반복 검색 시 결과 확인 가능 |
| MEDIUM | ui | 35행 | 설치와 색인 생성이 같은 문구로 대기 | 설치·실행 확인과 인덱스 준비를 구분하고 경과 시간 표시 | 현재 진행 단계 확인 가능 |
| MEDIUM | ui | 93행 | 마지막 검색 한 건만 확인 가능 | 클라이언트별 최근 성공 한 건씩 표시 | 상태 조회와 실제 검색 구분 |

## 기능 검증

| 확인한 동작 | 관찰 결과 |
|---|---|
| 자동 테스트 | 스킬, 빠른 요청, 검색 서비스, 실제 CLI, MCP 31개 통과. 건너뛴 항목 없음 |
| [설치 확인](../artifacts/codegraph/install-confirmation.png)과 [진행 표시](../artifacts/codegraph/installing.png) | 기존 CLI를 PATH에서 제외했다. 취소하면 인덱스가 생기지 않았다. 재시도한 설치와 인덱스 생성은 8.44초 걸렸다. 설치 단계 사이에 폴더가 달라지는 경우도 별도 테스트에서 차단했다. |
| 이름이 같은 프로젝트 두 개 | 설치본을 공유하고 A만 켰을 때 B에는 인덱스가 없었다. 사용 중에는 제거 버튼이 사라졌다. A를 끄고 관리 설치본을 제거해도 인덱스는 남았다. |
| [빈 결과](../artifacts/codegraph/no-matches.png)와 [심볼 지정](../artifacts/codegraph/search-test.png) | main은 0건, locateReceipt는 lib.js 첫 줄을 반환했다. [360px 화면](../artifacts/codegraph/narrow.png)에서 가로 넘침 없이 결과가 보였다. |
| 변경 반영과 권한 | 수동 갱신 후 미반영 0건, MCP 검색 시 새 함수 위치를 확인했다. 워크스페이스, code_search 그룹, codegraph_lookup, 하위 codegraph_query를 각각 끄면 검색이 차단됐다. |
| 실제 저장소 | 311개 파일에서 codegraph_action을 MCP로 3회 검색해 모두 src/codegraph.rs를 찾았다. 2.855초, 2.102초, 2.246초가 걸렸다. |
| [Claude 실행 기록](../artifacts/codegraph/claude-usage.png) | 도구명 없이 thirdSymbol의 위치를 물었다. Claude가 스킬을 발견하고 별도 스킬 호출 없이 groups → tools → describe → run 순서로 검색해 third.js를 답했다. MCP 호출 3.09초, 전체 답변 15.46초였다. 화면의 Cursor 항목은 클라이언트 분류 확인용 모의 요청이다. |
| 원격 | 격리된 SSH·Docker에 연결해 테스트용 CLI로 감지, 활성화, 갱신, 검색 미리보기, 비활성화를 확인했다. |

## 메모리와 실행 시간

같은 저장소에서 검색 전 상태 확인, 동기화, 재확인, 검색을 모두 유지했다. Windows에서 npm 패키지와 플랫폼 번들이 모두 0.9.9이고 실행 파일 위치를 확인할 수 있을 때만 번들을 직접 실행한다. 다른 버전과 구성은 기존 실행기를 사용한다.

| 실행 방식 | 실행 시간 중앙값 | 최대 RSS 합계의 중앙값 | 동시 프로세스 최대 |
|---|---:|---:|---:|
| npm 실행기 경유 | 1,828 ms | 176.6 MiB | 7 |
| 번들 직접 실행 | 1,656 ms | 140.1 MiB | 6 |

[측정 로그](../artifacts/codegraph/memory.log)에는 기존·변경·변경·기존·기존·변경 순으로 검색한 값이 있다. 각 실행에서 Python psutil로 검색 작업과 하위 프로세스의 RSS를 합산하고 표본 사이에 25ms씩 대기했다. 기존 방식은 메모리에 읽은 러너에서 실행기 선택만 원래 방식으로 바꿨다. 공유 페이지가 중복 집계되거나 짧은 피크가 빠질 수 있다. WinCMux 전체나 유휴 상태의 메모리는 이 수치로 판단할 수 없다.

## 재현

저장소 루트에서 릴리스 빌드를 준비한 뒤 실행한다. 첫 설치 테스트는 임시 데이터 폴더에 패키지를 다운로드한다. 저장소 검증은 기존 .codegraph를 갱신한다. Claude 검증은 별도로 WINCMUX_CODEGRAPH_AGENT_TEST 환경 변수를 claude로 지정하며 모델 사용량이 발생한다. 원격 테스트에는 Docker와 SSH 테스트 이미지가 필요하다.

```powershell
$env:WINCMUX_TEST_CODEGRAPH = '1'
node --test apps/desktop-tauri/tests/builtin-skills.test.cjs apps/desktop-tauri/tests/quick-requests.test.cjs apps/desktop-tauri/tests/code-search-service.test.cjs apps/desktop-tauri/tests/codegraph.test.cjs bridge/mcp/server.test.cjs
node --experimental-websocket apps/desktop-tauri/tests/workspace-sidebar.cjs --codegraph-onboarding
$env:WINCMUX_TEST_REPO_INDEX = '1'
node --experimental-websocket apps/desktop-tauri/tests/workspace-sidebar.cjs --codegraph
$env:WINCMUX_TEST_DOCKER_IMAGE = 'node:18-alpine'
node --experimental-websocket apps/desktop-tauri/tests/account-profiles-ui.cjs --docker --codegraph
./apps/desktop-tauri/tests/run-team-remote.ps1 -CodeGraph
```

## 미검증 범위

실제 Cursor·Codex 모델의 도구 자동 선택, 원격에서의 실제 패키지 설치와 검색 정확도, 스크린 리더와 밝은 테마는 검증하지 않았다. 일반 사용자를 모집한 조사도 진행하지 않았다.

**Approve** — 검토한 로컬 설정과 검색 확인 흐름에서 남은 HIGH 항목은 없다.
