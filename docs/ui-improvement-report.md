# WinCMux 데스크톱 UI 개선 분석 리포트

작성일: 2026-12-14  
기준 문서: `AGENTS.md`, `UI-GUIDE.md`  
분석 범위: 로컬(`index.html` + `styles.css` 계열) · SSH·Docker(`ssh-workspace.html` + `ssh-workspace.css` 계열)

## 분석 방법

| 구분 | 내용 |
| --- | --- |
| 정적 분석 | HTML/JS/CSS와 `UI-GUIDE.md` 공통 원칙을 대조. 단축키 바인딩·확인창·aria 속성·도구 배치를 소스에서 확인. |
| 실기 확인 | **이번 작업에서는 앱을 실행하거나 WebView 테스트를 돌리지 않음.** 아래 각 항목의 검증 방법은 후속 실기/테스트용 제안이다. |

공통 원칙에서 특히 대조한 축:

1. 같은 의미 동작의 이름·아이콘·위치·키보드 일치 (로컬 ↔ SSH·Docker)
2. 아이콘 버튼의 `title` + `aria-label`
3. 탭/대상 닫기 시 영향 확인
4. 검색·피드백(로딩/`aria-busy`/상태 문구) 패리티

---

## 개선 후보 (우선순위 순)

### 1. SSH·Docker «연결 끊기»에 실행 중 터미널 확인이 없다

**사용자 영향:** 높음. 한 번의 클릭으로 열린 폴더 탭·실행 중 에이전트/셸이 모두 정리된다. 폴더 탭 닫기는 확인 대화상자가 있는데, 연결 끊기는 바로 진행되어 실수 비용이 크다.

**발생 조건**

- SSH 또는 Docker 창이 연결된 상태
- 상단 `연결 끊기`(`#disconnect`)를 누르거나, 인증 대화상자를 취소하는 경로로 `disconnect()`가 호출될 때
- 열려 있는 environment/pane 개수와 무관하게 즉시 `rpc("disconnect")` 후 모든 pane `dispose`

**관련 위치**

- `apps/desktop-tauri/renderer/ssh-workspace.html` 36행 (`#disconnect`)
- `apps/desktop-tauri/renderer/ssh-workspace.js` 569–603행 (`disconnect`), 604행 (클릭 바인딩)
- 대조: 폴더/컨테이너 탭 닫기 확인 — 같은 파일 1110–1131행, HTML `closeEnvironmentDialog` 321–324행 근처

**개선안**

- 열린 터미널(또는 실행 중 세션)이 1개 이상이면 `closeEnvironmentDialog`와 같은 수준의 확인 UI를 띄운다.
- 문구에 **연결 자체 종료**와 **모든 작업환경 터미널 종료**를 명시한다 (UI-GUIDE: «연결이나 컨테이너 자체의 종료 여부를 명시»).
- Docker는 컨테이너 유지 여부를 SSH 폴더 닫기 문구와 일관되게 적는다.

**검증 방법**

- 정적: `disconnect` 경로에 확인 분기·i18n 키가 있는지 확인.
- 실기: 터미널 2개 이상 실행 중 → 연결 끊기 → 확인 취소 시 세션 유지, 확인 시 연결 화면으로 복귀. Docker에서도 동일.

---

### 2. Pane 숨기기 단축키가 로컬과 SSH·Docker에서 다르다

**사용자 영향:** 높음. UI-GUIDE «같은 키보드 동작» 위반. 로컬에서 익힌 `Ctrl+Alt+W`가 원격에서는 동작하지 않고, 원격은 `Ctrl+Alt+H`를 쓴다.

**발생 조건**

- 로컬: 포커스된 pane에서 `Ctrl+Alt+W` → hide
- SSH·Docker: 같은 맥락에서 `Ctrl+Alt+H` → hide (`KeyW`는 원격 핸들러에 없음)

**관련 위치**

- 로컬 버튼/힌트: `apps/desktop-tauri/renderer/renderer.panes.js` 3215–3219행 (`Ctrl+Alt+W`)
- 로컬 키 처리: 같은 파일 3615–3618행 (`key === "w"`)
- 로컬 단축키 도움말: `apps/desktop-tauri/renderer/index.html` 381행 (`Ctrl+Alt+W` Hide pane)
- 원격 버튼/힌트: `apps/desktop-tauri/renderer/ssh-workspace.js` 1691행 (`Ctrl+Alt+H`)
- 원격 키 처리: 같은 파일 1724–1732행 (`KeyH`만 hide, `KeyQ`/`KeyP`와 함께)

**개선안**

- 원격 hide를 **로컬과 동일하게 `Ctrl+Alt+W`**로 맞춘다 (버튼 `title`/aria, keydown, 필요 시 도움말).
- 기존 `Ctrl+Alt+H`를 쓰는 사용자가 있다면 한동안 둘 다 허용한 뒤 제거하는 전환을 검토한다.
- 로컬 단축키 오버레이와 원격 도움말(항목 4)에 동일 표기를 넣는다.

**검증 방법**

- 정적: 세 화면 소스에서 hide 바인딩 문자열이 일치하는지 grep.
- 실기: 로컬·SSH·Docker 각각에서 hide 단축키 → 숨김 목록에 나타나고 세션이 유지되는지 확인. 기존 `H` 잔존 여부도 명시적으로 점검.

---

### 3. «대화 이력»이 로컬 상단 알림 그룹에만 있고, SSH·Docker 헤더 알림 그룹에는 없다

**사용자 영향:** 중상. 기능은 원격에도 있으나 위치가 달라 발견·학습 비용이 커진다. UI-GUIDE 표의 «상단 알림 도구» 패리티와 «같은 이름·아이콘·위치»에 어긋난다.

**발생 조건**

- 로컬: 상단 `toolbar-notifications`에서 아이콘+라벨 «대화 이력»으로 열림
- SSH·Docker: `workspace-notice-tools`에는 화면 설정·알림·예약 알림만 있고, 대화 이력은 터미널 헤더의 텍스트 버튼(`#remoteConversationBtn`)에만 있음

**관련 위치**

- 로컬: `apps/desktop-tauri/renderer/index.html` 123–133행 (`toolbar-notifications`, `#conversationBtn`)
- 원격 헤더 알림 그룹: `apps/desktop-tauri/renderer/ssh-workspace.html` 31–35행 (`workspace-notice-tools` — 대화 이력 없음)
- 원격 대화 버튼: 같은 파일 134행 (`#remoteConversationBtn`, `title`만 있고 **`aria-label` 없음**)
- UI-GUIDE 공통 기준 표: 상단 알림 도구 로컬/`workspace-notice-tools` 대응

**개선안**

- SSH·Docker `workspace-notice-tools`에 로컬과 같은 의미의 대화 이력 아이콘 버튼을 둔다 (이름·아이콘·`aria-label` 정렬).
- 터미널 헤더의 중복 버튼은 제거하거나, UI-GUIDE «동일 기능 버튼 중복 배치 금지»에 맞게 한곳으로 통합한다.
- `#remoteConversationBtn`에 `aria-label`을 보강한다.

**검증 방법**

- 정적: 세 HTML에서 대화 이력 진입점이 같은 그룹·같은 접근성 속성을 갖는지 확인.
- 실기: SSH·Docker에서 상단 알림 옆 버튼으로 대화 이력 다이얼로그가 열리는지, 키보드로 초점이 가는지 확인. `remote-conversations` 관련 UI 테스트와 맞춘다.

---

### 4. SSH·Docker에 단축키 도움말(Ctrl+/ 오버레이)이 없다

**사용자 영향:** 중. 원격에도 분할·이동·숨김·균등 배분 등 단축키가 있으나, 로컬만 `Ctrl+/` 도움말로 발견할 수 있다. 항목 2의 불일치도 도움말 부재로 더 잘 드러나지 않는다.

**발생 조건**

- 로컬: `#shortcutHelpBtn` / `#shortcutOverlay`, `Ctrl+/` 토글
- SSH·Docker: 동등한 오버레이·도움 버튼·`Ctrl+/` 핸들러 없음 (키 처리는 pane별·일부 document 리스너만)

**관련 위치**

- 로컬 UI: `apps/desktop-tauri/renderer/index.html` 137행, 356–402행
- 로컬 로직: `apps/desktop-tauri/renderer/renderer.js` 200행대 `toggleShortcutHelp`, 3714행, 3782행(Escape)
- 원격 단축키 예: `ssh-workspace.js` 1690–1692행, 2016행(Esc 이동 취소), 2095행대(`Ctrl+Shift+E`)

**개선안**

- SSH·Docker에도 로컬과 같은 단축키 패널(또는 공유 컴포넌트)을 제공한다.
- 원격 전용 항목(사이드바 접기, Docker `/` 검색 등)만 구분해 표기하고, pane 조작 키는 로컬과 동일하게 맞춘 뒤 문서화한다.
- Escape로 닫기·포커스 복귀는 로컬과 동일하게 맞춘다.

**검증 방법**

- 정적: 원격 HTML/JS에 도움말 엔트리와 i18n 반영 여부 확인.
- 실기: SSH·Docker에서 `Ctrl+/` → 목록 표시 → Esc로 닫힘. 목록의 hide 키가 실제 바인딩과 일치하는지 대조.

---

### 5. 파일 보기: 로컬 아이콘 버튼 접근성 누락 + 원격 검색 지우기 부재

**사용자 영향:** 중. 스크린 리더/키보드 사용 시 로컬 파일 보기 헤더·미리보기 이동 버튼이 이름 없이 읽힐 수 있고, SSH·Docker에서는 검색어를 한 번에 비우는 컨트롤이 없어 필터 해제 흐름이 로컬과 다르다.

**발생 조건**

- 로컬 파일 보기 열림: `#viewerRefresh`, `#viewerClose` 등이 `title`만 있고 `aria-label` 없음. 미리보기 `↑`/`↓`, 검색 지우기 `×`, 찾기 이전/다음도 동일 패턴.
- SSH·Docker 파일 보기: 검색 줄에 submit·필터만 있고 로컬 `#viewerSearchClear`에 해당하는 버튼이 없음.

**관련 위치**

- 로컬 헤더: `apps/desktop-tauri/renderer/index.html` 160행 (`viewerRefresh`/`viewerClose`)
- 로컬 검색 지우기: 168행 (`#viewerSearchClear`, `title`만)
- 로컬 미리보기 이동·찾기: 178행 (`viewerPrevious`/`viewerNext`/`viewerFindPrevious`/`viewerFindNext` — `title` 위주)
- 원격 검색 UI: `apps/desktop-tauri/renderer/ssh-workspace.html` 159행 (clear 없음)
- 원격은 refresh/close에 `aria-label` 있음: 149–150행 (로컬보다 양호 — 패리티를 로컬에 맞출 여지)
- UI-GUIDE: «아이콘 버튼에는 `title`과 `aria-label`», 파일 보기 검색 패리티는 `docs/viewer-search-parity.md`

**개선안**

- 로컬 아이콘 전용 컨트롤에 원격과 같은 수준의 `aria-label`(및 필요 시 i18n)을 부여한다.
- SSH·Docker 검색 줄에 «검색 지우기»를 추가하고, 이름·내용·필터 상태를 로컬과 같은 규칙으로 초기화한다.
- (선택) 로컬의 이전/다음 파일·현재 파일 찾기 바를 원격에도 맞출지는 별도 패리티 이슈로 추적. 본 항목에서는 접근성+검색 clear를 우선한다.

**검증 방법**

- 정적: 아이콘 버튼 `aria-label` 누락 목록을 HTML에서 재스캔. 원격 clear 핸들러·상태 초기화 코드 존재 확인.
- 실기: 스크린 리더 또는 접근성 트리로 버튼 이름 확인. 원격에서 검색 후 clear → 트리/결과가 전체 목록으로 돌아가는지, `remote-viewer-ui`/`viewer` 관련 테스트로 회귀.

---

## 참고로 본 일치 항목 (개선 후보에서 제외)

정적 기준으로 이미 UI-GUIDE와 대체로 맞는 부분:

- 터미널 배치 변경 후 Esc 취소: 로컬·원격 모두 존재
- 균등 배분 `Ctrl+Shift+E`: 로컬·원격 모두 존재
- 파일 보기 폴더 펼침/미리보기 로딩 + `aria-busy`: 로컬 `renderer.workspace-viewer.js`, 원격 `ssh-workspace.js` 모두 구현
- SSH·Docker 사이드바 접기 + 헤더 컨텍스트 한 줄: `ssh-workspace.js` 사이드바 토글 구현

---

## 후속 권장 순서

1. 항목 1 (연결 끊기 확인) — 실수 시 세션 손실 방지
2. 항목 2 (hide 단축키 통일) — 소규모 변경, 즉시 체감
3. 항목 3–4 (대화 이력 위치 · 단축키 도움말) — 발견성
4. 항목 5 (파일 보기 a11y · 검색 clear) — 접근성·검색 패리티

제품 코드 수정과 커밋은 본 분석 범위에 포함하지 않았다.
