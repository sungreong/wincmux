---
name: wincmux-ui-naming
description: WinCMux UI 네이밍과 UX 라이팅. Use when designing, implementing, translating or reviewing user-facing feature names, window titles, menus, buttons, settings, tooltips, messages or accessible names in WinCMux. Applies to Korean and English, local, SSH and Docker. Excludes internal code-only renames.
---

# WinCMux UI 이름 짓기

저장소 루트에서 `UI-GUIDE.md`와 `docs/ui-naming.ko.md`를 읽는다. 용어표 원본은 `docs/ui-naming.ko.md` 한 곳에 둔다.

- 핸들러와 주변 문구에서 대상과 실제 결과를 확인한다. 새로 만들기와 이동, 초안 추가와 전송, 숨기기와 종료를 구별한다.
- 같은 개념의 기존 명칭을 재사용한다. 처음 보는 사람이 헷갈릴 만한 두 기능은 나란히 놓고 각각 무엇이 유지되거나 달라지는지 설명한다.
- 한국어와 영어로 제목, 동작, 접근성 이름을 정하고 해당 화면에서 일관되게 적용한다. 새 개념은 공통 용어표에도 기록한다. 사용자 지정 이름, 내부 식별자, 저장 키와 API 호환성을 지킨다.
- 변경한 영역에 맞춰 좁은 화면, 중복 이름, 입력 대상 전환, 취소·종료 결과를 검증한다. 창 제목은 실제 Windows 제목을 확인한다.
- 검토만 요청받으면 파일을 수정하지 않는다. 혼동되는 표현과 권장 표현, 동작 근거, 검증 결과를 간결하게 보고한다.
