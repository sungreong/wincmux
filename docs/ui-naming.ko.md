# WinCMux UI 명명 기준

처음 보는 사람이 이름만 읽고 어느 창인지, 누르면 무엇이 바뀌는지, 실행 중인 작업이 유지되는지 알 수 있게 쓴다. 아래 용어표를 한국어와 영어의 공통 기준으로 사용한다.

## 창 이름과 동작

| 화면 | 한국어 / English | 구별하는 기준 | 메뉴 예시 |
|---|---|---|---|
| main | WinCMux | 기본 창 제목과 설치 제품명은 그대로 유지 | 기본 창으로 이동 |
| 파일 목록 | 검색 / Search · 검색 지우기 / Clear search · 필터 / Filters | 돋보기, ×, 깔때기 순으로 표시한다. 필터가 있으면 깔때기에 개수를 표시하고 같은 수를 접근성 이름에도 넣는다. | 필터 2 |
| 파일 목록 | 이 폴더만 보기 / Show only this folder · 전체 트리 보기 / Show full tree | 선택한 폴더에 범위를 한정하는 동작과 전체 목록으로 돌아가는 동작을 구분한다. | 전체 트리 보기 |
| 파일 목록 | 선택한 폴더 등록 / Save selected folder · 숨긴 항목 관리 / Manage hidden items | 더하기 표시가 있는 폴더는 등록, 체크 표시가 있는 폴더는 등록 완료, 빗금 친 눈은 숨긴 항목 관리에 사용한다. | 선택한 폴더 등록 |
| 로컬·SSH·Docker | 즐겨찾기 추가 / Add favorite · 즐겨찾기 해제 / Remove favorite | 별표를 표시하고 즐겨찾기만 모아 볼 수 있다. | 즐겨찾기만 |
| 로컬·SSH·Docker | 상단 고정 / Pin to top · 상단 고정 해제 / Unpin from top | 즐겨찾기와 별도로 목록 맨 앞에 배치한다. 필터를 적용하면 조건에 맞는 항목만 표시한다. | 상단 고정 |
| SSH·Docker | 페이지당 폴더 / Folders per page | 열린 폴더 목록의 표시 개수를 바꾼다. 페이지 이동은 터미널 선택을 바꾸지 않는다. | 이전 페이지 · 다음 페이지 · 현재 폴더 보기 |
| SSH·Docker | 폴더 찾아보기 / Browse folders | 하위 폴더를 탐색하고 취소할 수 있다. | 폴더 찾아보기 |
| SSH·Docker | 이 폴더 열기 / Open this folder | 현재 경로를 작업공간에서 바로 열거나 이미 열린 폴더로 이동한다. | 이 폴더 열기 |
| desk | 워크스페이스 창 / Workspace window | 같은 작업공간에서 터미널 배치를 별도로 관리한다. 새 창을 열어도 기존 터미널은 제자리에 있다. | 새 워크스페이스 창 열기 |
| focus | 터미널 창 / Terminal window | 터미널 하나나 그룹을 옮기거나 빈 창에서 도구를 실행한다. 기존 터미널을 옮기면 세션이 이어진다. | 터미널을 새 창으로 이동 · 빈 터미널 창 열기 |
| 이전 대화 불러오기 | 열린 대화만 / Open conversations only · 현재 대화 / Current conversation · 터미널로 이동 / Go to terminal | 같은 계정에서 열린 대화는 현재 터미널과 다른 터미널을 구분한다. 다른 터미널에 열린 대화는 해당 위치로 이동한다. | 현재 터미널에 열림 · 다른 터미널에 열림 · 작업 중 |
| 파일 다운로드 | 파일 덮어쓰기 / Overwrite file · 덮어쓰기 / Overwrite | 확장자를 복원한 파일이 이미 있으면 파일 이름을 보여 주고 덮어쓸지 확인한다. | 덮어쓰기 · 취소 |
| float | 플로팅 입력창 / Floating input | 선택하거나 고정한 터미널에 입력한다. 새 세션을 만들지 않는다. | 플로팅 입력창 열기 |
| board | 창 관리 / Window manager | 여러 창을 확인하고 정리한다. | 창 관리 열기 |
| SSH 또는 Docker | SSH / Docker | 연결 환경을 나타낸다. Docker를 SSH로 사용하면 SSH/Docker로 표시한다. | SSH 연결 · Docker 열기 |

작업 표시줄 제목은 **창 종류와 번호 → 환경 → 터미널 이름 → 실행 도구 → 워크스페이스 → WinCMux** 순으로 쓴다. 없는 항목과 중복을 뺀다. 번호는 창을 가리킨다. 플로팅 입력창에 붙은 번호는 입력을 받는 워크스페이스 창 번호다. 터미널 이름에 붙은 숫자와 구별한다. 고정한 입력창은 고정한 대상의 이름을 유지한다.

- `워크스페이스 창 #2 · 결제 수정 · Claude · 쇼핑몰 · WinCMux`
- `터미널 창 #3 · SSH · 배포 확인 · Codex · 쇼핑몰 · WinCMux`
- `플로팅 입력창 #2 (고정) · 결제 수정 · Claude · 쇼핑몰 · WinCMux`

초안, 명령 원문, 계정 식별자, 인증값, 전체 경로를 제목에 추가하지 않는다. 직접 지정한 이름은 보존한다. 창 번호와 이름은 표시용이다. 라우팅에는 실제 워크스페이스·창·세션 ID를 쓴다.

## 기능 이름과 문구

| 상황 | 권장 표현 | 확인할 동작 |
|---|---|---|
| 새로 생성 / 기존 대상 이동 | 새 터미널 열기 / 터미널을 새 창으로 이동 | 기존 세션을 계속 사용하는가 |
| 작성 / 전달 / 실행 | 초안에 추가 / 전송 / 명령 실행 | 대상의 입력창에만 남는가, 바로 제출하는가 |
| 가리기 / 창 닫기 / 프로세스 종료 | 터미널 숨기기 / 창 닫기 / 세션 종료 | 닫은 뒤 프로세스와 작업이 남는가 |
| 등록 해제 / 원본 제거 | 목록에서 제거 / 파일 삭제 | 디스크의 파일이 삭제되는가 |
| 설정 / 상태 | 항상 위에 표시 / 입력 대상 고정됨 | 켰을 때의 동작과 현재 상태가 구별되는가 |
| 성능 및 리소스 / Performance and resources | 성능 모드 / Performance mode · 절약 / Efficiency · 균형 / Balanced · 빠른 응답 / Responsive | CPU와 전용 RAM은 앱과 WebView2만 측정한다. |
| 터미널 성능 | 숨긴 터미널 그리기 중지 / Pause hidden terminal drawing · 그래픽 메모리 자동 정리 / Release idle graphics memory | 작업과 출력 수집은 유지한다. |
| 보관량과 대기 시간 | 새 터미널 출력 보관량 / New terminal scrollback · 음성 모델 자동 해제 / Unload idle voice model | 줄 수는 새 화면에만 적용하고 음성 입력과 해제 시간을 공유한다. |
| 입력 모드 | 일반 메시지 / Plain message · CLI 명령·스킬 / CLI command or skill | 말풍선과 명령 프롬프트 아이콘으로 구분하고 선택 상태와 이름을 제공한다. |
| 전송 동작 | 전송 / Send · 대기열에 추가 / Add to queue · 예약 전송 / Schedule send | 현재 동작에 맞춰 아이콘과 접근성 이름을 바꾼다. |
| 받아쓰기 취소 / Cancel dictation | 미리보기 안의 × 또는 Esc | 중지는 인식한 글을 추가하고 취소는 원래 초안을 유지한다. |
| 음성 입력 시안 | 음성 입력 사용 / Enable voice input · 받아쓰기 시작 / Start dictation · 받아쓰기 중지 / Stop dictation | 기능을 켜도 마이크는 시작하지 않는다. 중지하면 일반 메시지 초안에만 반영한다. |
| 음성 모델 시안 | 모델 다운로드 / Download model · 메모리에서 내리기 / Unload model · 모델 파일 삭제 / Delete model file | 내려받은 파일을 유지하는 동작과 디스크에서 지우는 동작을 구분한다. |

기능과 탭에는 익숙한 명사를, 동작에는 대상과 구체적인 동사를 쓴다. 한국어는 대상 뒤에 동사를 두고 영어는 동사로 시작한다. 뜻이 불분명한 ‘처리’, ‘확인’, ‘진행’은 실제 결과로 바꾼다. `focus`나 `desk` 같은 코드 이름을 그대로 번역하지 않는다. 새로운 이름을 정할 때는 실제 메뉴에서 함께 보이는 비슷한 동작과 나란히 비교한다.

## 적용과 검증

1. 클릭 핸들러와 상태 변화를 읽고 대상, 실행 결과, 유지되는 데이터, 취소 가능 여부를 적는다. 같은 개념은 용어표에서 재사용한다.
2. 한국어·영어의 제목, 메뉴, 툴팁, 접근성 이름, 확인창에서 같은 대상을 쓰는지 확인한다. 내부 키와 공개 API 변경은 별도 호환성 검토가 필요하다.
3. 새 개념이면 위 표에 정의, 가까운 기존 개념과의 차이, 대표 동작을 추가한다. 명칭을 설명하기 위해 별도 교육이 필요한지 검토한다.
4. 좁은 화면과 작업 표시줄에서 앞부분만 읽어도 구별되는지 본다. 같은 이름의 터미널 두 개, 긴 사용자 지정 이름, 고정·해제, 언어 전환, 로컬·SSH·Docker를 해당 기능 범위에서 확인한다. 검증하지 못한 환경은 결과에 명시한다.

## 데이터 파일 미리보기

- 표 보기(Table), 트리 보기(Tree), 원문(Raw), 스키마(Schema)는 같은 파일 안에서 바꾸는 보기 방식이다. 소스 보기(View source)는 기존 텍스트 뷰어로 연다.
- 시트(Sheet)와 테이블(Table)은 파일 안에서 선택하는 대상이다. 불러온 행 검색(Search loaded rows)과 불러온 행 정렬(Sort loaded rows)은 현재 불러온 범위에 적용한다.
- 복사(Copy)는 선택한 셀을 탭으로 구분해 복사한다. 전달(Transfer)은 파일 위치와 선택한 값을 대상 에이전트의 초안에 추가한다.

## 근거

- [Microsoft Windows 작업 표시줄 지침](https://learn.microsoft.com/en-us/windows/win32/uxguide/winenv-taskbar)의 창 제목 구분과 잘림 방지 원칙을 적용했다. 구형 Windows 지침이므로 최신 화면에서 직접 확인한다.
- [Apple HIG Labels](https://developer.apple.com/design/human-interface-guidelines/labels)와 [Menus](https://developer.apple.com/design/human-interface-guidelines/menus)를 참고해 화면의 대상과 행동을 구분했다.
- [토스의 8가지 라이팅 원칙](https://toss.tech/article/21022)을 참고해 익숙한 한국어와 다음 동작을 우선했다.
- [공개 UX writing 스킬](https://github.com/kinantid/skills/blob/main/skills/ux-writing/SKILL.md)과 로컬 `better-writing` 스킬의 적용 범위를 비교했다. 이 문서의 제품 용어와 제목 순서는 WinCMux에서 정한 기준이다.
