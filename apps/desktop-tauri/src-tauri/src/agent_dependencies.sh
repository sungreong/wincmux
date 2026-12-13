# Runs inside the selected SSH host or container, before the CLI installer.
set -e
packages=
for tool do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'WinCMux: %s 설치가 필요합니다.\n' "$tool"
        case "$tool" in
            mktemp) packages="$packages coreutils" ;;
            curl) packages="$packages curl ca-certificates" ;;
            bash) packages="$packages bash" ;;
            *) exit 1 ;;
        esac
    fi
done
[ -n "$packages" ] || exit 0

manager=
for candidate in apt-get apk dnf microdnf yum; do
    if command -v "$candidate" >/dev/null 2>&1; then
        manager=$candidate
        break
    fi
done
if [ -z "$manager" ]; then
    printf '지원하는 패키지 관리자가 없습니다. 대상 호스트 또는 컨테이너 이미지에 다음 패키지를 설치한 뒤 다시 시도하세요:%s\n' "$packages" >&2
    exit 1
fi
admin=
if [ "$(id -u)" != 0 ]; then
    if ! command -v sudo >/dev/null 2>&1; then
        printf '관리자 권한이 필요합니다. 대상 환경에서 root로 %s 패키지를 설치한 뒤 다시 시도하세요:%s\n' "$manager" "$packages" >&2
        exit 1
    fi
    admin=sudo
fi
printf 'WinCMux: %s에서 설치합니다:%s\n' "$manager" "$packages"
case "$manager" in
    apt-get) $admin apt-get update && $admin apt-get install -y $packages ;;
    apk) $admin apk add --no-cache $packages ;;
    *) $admin "$manager" install -y $packages ;;
esac
