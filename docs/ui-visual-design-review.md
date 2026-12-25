# WinCMux 시각 디자인 리뷰 (로컬 · SSH · Docker)

**방법:** `UI-GUIDE.md`, `design-tokens.css`, `styles.css`, `ssh-workspace.css`, `form-controls.css`, `index.html`, `ssh-workspace.html` 정적 대조.  
**스크린샷/실기 캡처:** 이번 검토에서 **검증하지 않음**. 아래 수치·셀렉터는 소스 추론이며, 픽셀 밀도·대비·줄임표 겹침은 실기 캡처로 확인해야 한다.

---

### 1. (1순위) 원격 `:root`가 디자인 토큰을 덮어써 팔레트·기본 타이포가 갈라짐

| 항목 | 내용 |
| --- | --- |
| **화면** | SSH·Docker (`ssh-workspace.html`이 `design-tokens.css` 후 `ssh-workspace.css` 로드) vs 로컬 |
| **셀렉터·현재값** | `ssh-workspace.css` `:root` → `font: 14px "Segoe UI", sans-serif; color: #e7ebf3; background: #11151c` |
| **토큰 기준** | `--type-body: 13px`, `--font-ui: "Segoe UI Variable Text", …`, `--text-primary: #e5e9ef`, `--surface-canvas: #101215` |
| **문제** | 같은 제품인데 원격 기본 글자·캔버스·본문 크기가 로컬과 어긋남. 사이드바 등 일부만 `var(--surface-panel)`을 써서 **한 화면 안에서도** 하드코딩(#151c26, #18212e)과 토큰이 혼재. |
| **제안** | 원격 `:root` 오버라이드 제거(또는 토큰 별칭만). 하드코딩 표면/테두리를 `--surface-*` / `--border-*`로 치환. |
| **검증** | 정적: 원격 CSS에서 `#11151c|#e7ebf3|font:\s*14px` grep 잔존 여부. 실기: 로컬·SSH·Docker 나란히 캡처해 배경·본문 대비 일치 확인. |

---

### 2. 컨트롤 높이·클릭 영역이 28 / 30 / 32로 섞여 리듬이 깨짐

| 항목 | 내용 |
| --- | --- |
| **화면** | 공통 (UI-GUIDE: 팀/폼 **32px**, 좁은 도구 **28px**) |
| **셀렉터·현재값** | `--form-control-height: 32px`; `--control-height: 28px`; 로컬 `.panel-center > .toolbar .toolbar-btn` → `32×32`; 원격 `.icon-control` → `min-width: 30px; min-height: 28px`; `.workspace-notice-tools .icon-control` → `height: 30px`; `.target button/input/select` → `min-height: 30px`; `.composer-icon-button` → `30×30`; `.group-chip` → `min-height: 26px` |
| **문제** | “아이콘 버튼 32px 안팎” 원칙과 어긋나는 줄이 헤더·사이드바·컴포저에 공존해 **밀도·정렬 기준선이 화면마다 다름**. |
| **제안** | 헤더/사이드바/알림 아이콘은 32px로 통일. 파일 보기·터미널 내부 검색 줄만 28px. 칩은 28px 하한으로 맞춤. |
| **검증** | 정적: 주요 chrome 셀렉터 `min-height`/`height` 표. 실기: 헤더·사이드바·툴바 아이콘 baseline 캡처·경계 검사. |

---

### 3. 섹션 제목 스케일이 화면·영역마다 달라 계층이 약함

| 항목 | 내용 |
| --- | --- |
| **화면** | 로컬 좌측 / SSH·Docker 사이드바·연결 화면 |
| **셀렉터·현재값** | 로컬 `.panel h2` → `font-size: var(--type-title)` (**18px**); 원격 `.workspace-sidebar-heading strong` → **13px**; `.setup-heading h1` → **26px / weight 650** (토큰 `--type-display`는 **20px**); 원격 `:root` 본문 **14px** vs 로컬 **13px** |
| **문제** | 같은 “작업 대상/패널 제목”인데 로컬은 display급, 원격 사이드바는 caption급. 연결 화면 h1만 과도하게 커서 **작업 중 chrome과 온보딩의 위계가 단절**. |
| **제안** | 패널/사이드바 제목 → `--type-heading`(14px) 또는 `--type-subtitle`(16px) 통일. Setup h1 → `--type-display`(20px) + `--weight-strong`. 본문 루트는 `--type-body`. |
| **검증** | 정적: h1/h2/sidebar strong 글자 크기 표. 실기: 연결 전/후·로컬 사이드바 제목 대비 캡처. |

---

### 4. Primary CTA·배지 accent가 토큰과 불일치해 강조 무게가 다름

| 항목 | 내용 |
| --- | --- |
| **화면** | SSH·Docker 연결 CTA / 알림 배지 vs 로컬 툴바 배지·공통 accent |
| **셀렉터·현재값** | `#connect` → `background/border: #a9caff; color: #101928; font-weight: 650`; 토큰 `--accent: #9ab9df`, `--text-on-accent: #101923`; 원격 `.workspace-notice-tools span` → `color: #c9ddfc; background: #304d70`; 로컬 `.panel-center > .toolbar .toolbar-count` → `background: var(--accent); color: var(--text-on-accent); font-size: 10px` |
| **문제** | 원격 연결 버튼·배지가 더 밝고 채도 높은 블루라 **브랜드 accent와 이중 체계**. 로컬 카운트 배지는 토큰 accent로 채워져 강조 언어가 다름. |
| **제안** | `#connect` → `background: var(--accent); color: var(--text-on-accent)`. 원격 배지 → 로컬과 동일하게 `--accent` / `--text-on-accent` (또는 `--accent-surface` + `--accent-hover`). |
| **검증** | 정적: `#a9caff|#304d70|#c9ddfc` 잔존. 실기: CTA·배지 나란히 캡처, 고대비/forced-colors 스팟 체크. |

---

### 5. 원격 터미널 헤더가 아이콘 chrome과 텍스트 버튼이 섞여 강조가 분산

| 항목 | 내용 |
| --- | --- |
| **화면** | SSH·Docker 작업 중 (`#workArea` · `.terminal-launch`) |
| **셀렉터·현재값** | `.terminals > header` → `background: #18212e; padding: 6px 8px`; `#newTerminal` / `#remoteConversationBtn` / `#hiddenRemotePanes`는 기본 `button` 패딩(`6px 9px`)·텍스트; `.terminal-tools .icon-control`은 아이콘 32×30대; `.top` → `min-height: 52px; padding: 10px 16px` |
| **로컬 대조** | `.panel-center > .toolbar .toolbar-btn` → 아이콘만(`font-size: 0`, 32×32), 라벨 숨김; 그 아래 `.group-bar` `min-height: 30px` |
| **문제** | 원격은 상단 아이콘 클러스터 + 터미널 헤더 텍스트 CTA가 겹쳐 **1차 행동(+ 셸 / 파일 보기) 시각 무게가 분산**. 로컬은 툴바 밀도를 아이콘으로 맞춘 뒤 그룹 바로 계층을 나눔. |
| **제안** | 터미널 헤더 보조 동작은 `.icon-control`+`aria-label`로 정렬(로컬 툴바 패턴). Primary만 짧은 텍스트 또는 accent outline 유지. 헤더 패딩을 `--space-2`/`min-height: 32~36` 쪽으로 압축해 pane에 높이 양보. |
| **검증** | 정적: `.terminal-launch` 자식이 아이콘/텍스트 혼재인지. 실기: 동일 창 너비에서 헤더 줄 수·pane 가용 높이 캡처 (UI-GUIDE: 사이드바 접을 때 터미널 높이 소모 금지와 같은 밀도 축). |

---

## 1순위

**원격 `ssh-workspace.css` `:root` 및 하드코딩 팔레트를 `design-tokens.css`에 맞추는 것.**  
이후 높이(2)·타이포(3)·accent(4) 정렬 비용이 크게 줄어든다.

---

**근거 구분:** 위 전부 **정적 추론**. 스크린샷으로 확인된 항목은 없음.
