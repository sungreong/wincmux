---
name: wincmux-voice
description: Diagnose Korean TinyASR model installation and explain microphone, memory, and draft controls for WinCMux on Windows.
---

# WinCMux 음성 입력 진단

설치 여부나 무결성을 물으면 이 스킬의 scripts/status.ps1을 Windows 호스트에서 실행한다. 현재 저장소의 모델 명세와 이 PC에 설치된 세 파일의 크기 및 SHA-256을 비교한다. 누락되거나 다른 버전이면 화면 설정 → 음성 입력에서 다시 다운로드하도록 안내한다. 원격 서버에서는 호스트 상태를 추측하지 않는다.

파일 상태와 실행 상태를 구분한다. 스크립트는 마이크 권한, 메모리, 사용 스위치를 읽지 않는다. 이 상태는 화면 설정 → 음성 입력에서 확인한다. 마이크가 보이지 않으면 일반 메시지 모드와 사용 스위치를 확인하고 장치가 바뀌면 Windows 기본 장치를 선택하도록 안내한다.

관리 동작은 사용자가 화면에서 실행한다. 메모리에서 내리기는 파일을 보존한다. 끄기는 진행 중인 받아쓰기를 취소한다. 모델 파일 삭제는 다시 설치할 때 다운로드가 필요하다. 스킬은 녹음을 시작하거나 음성·초안·장치 식별자를 읽지 않는다.
