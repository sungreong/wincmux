# WinCMux 성능 및 리소스

화면 설정 → 성능 및 리소스에서 조정한다. CPU는 논리 프로세서 전체를 100%로 환산하며 전용 RAM은 Windows의 전용 작업 집합을 합산한다. 설정 탭이 보이는 동안에만 약 2초마다 WinCMux 화면, 하위 WebView2, 연결된 로컬 코어를 조회한다. 터미널에서 실행 중인 CLI, 컨테이너, 원격 서버의 메모리는 제외한다.

| 모드 | 표시 중 상태 확인 | 창을 숨겼을 때 | 숨긴 터미널 그리기 중지와 그래픽 메모리 정리 기본값 |
| --- | ---: | ---: | --- |
| 절약 | 6초 | 30초 | 켬 |
| 균형 | 3초 | 12초 | 켬 |
| 빠른 응답 | 3초 | 3초 | 끔 |

- 모드는 로컬 에이전트 상태의 주기적 확인 간격과 그래픽 절약 옵션의 기본값을 조정한다. 직접 바꾼 스위치는 모드 변경 후 유지된다. 에이전트 이벤트와 터미널 입출력은 계속 처리한다.
- 새 터미널 출력 보관량은 화면에서 위로 스크롤할 수 있는 줄 수다. 기본 5,000줄이다. 이미 열린 터미널과 별도로 저장한 작업 이력에는 영향을 주지 않는다.
- 화면이 숨겨지면 커서 깜박임과 그리기를 중지하고 선택에 따라 WebGL 리소스를 해제한다. 복귀하면 남아 있는 버퍼를 다시 그린다. WebView2의 로그인 데이터와 디스크 캐시는 지우지 않는다.
- 음성 입력과 성능 설정은 모델 해제 시간을 공유한다. 마이크를 켜면 기기에 설치된 파일로 워커를 시작한다. 중지 시 마이크는 즉시 해제한다. 기본 1분 뒤 워커를 종료하며 메모리를 더 아끼려면 ‘즉시’를 고른다. 기존에 지정한 시간은 유지한다.
- TinyASR의 음성 감지에 조용한 구간도 전달한다. 인식 결과가 바뀔 때만 미리보기를 갱신한다. 음성 입력을 켜 두는 것만으로 녹음하지 않는다.

## 검증 방법

PowerShell에서 설치 파일을 임시 폴더에 풀고 `$exe`에 그 폴더의 wincmux-tauri.exe 절대 경로를 지정한다. 벤치마크는 별도의 임시 프로필, 코어 연결, 숨김 창을 사용한다.

```powershell
node --test apps/desktop-tauri/tests/performance.test.cjs apps/desktop-tauri/tests/terminal-renderer.test.cjs
$env:WINCMUX_PERF_ONLY = '1'
node --experimental-websocket apps/desktop-tauri/tests/benchmark.cjs $exe
$env:WINCMUX_PERF_ONLY = $null
$env:WINCMUX_RESOURCE_LIFECYCLE = '1'
node --experimental-websocket apps/desktop-tauri/tests/benchmark.cjs $exe
$env:WINCMUX_RESOURCE_LIFECYCLE = $null
```

첫 실행은 단일·6분할 출력 원문과 순서, 지연, 앱 메모리를 비교한다. 둘째 실행은 확인 창 위치와 취소, 리소스 표시, 숨긴 터미널의 출력 및 복귀를 1,500회 확인한다. 메모리 값은 실행 조건에 따라 변하므로 같은 PC에서 순서를 바꿔 비교한다. 짧은 반복 검사는 장시간 실행 중 발생할 수 있는 누수를 모두 배제하지 않는다.
