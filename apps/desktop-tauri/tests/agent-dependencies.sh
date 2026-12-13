#!/bin/sh
set -eu
script="$(dirname "$0")/../src-tauri/src/agent_dependencies.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export LOG="$scratch/log"
stub() {
    printf '#!/bin/sh\n%s\n' "$2" > "$scratch/$1"
    chmod +x "$scratch/$1"
}
run_check() {
    PATH="$scratch" /bin/sh "$script" "$@"
}
stub id 'echo 0'
stub apt-get 'echo "$*" >> "$LOG"'
run_check curl bash
grep -Fx 'update' "$LOG"
grep -Fx 'install -y curl ca-certificates bash' "$LOG"
stub apt-get 'exit 42'
run_check curl && exit 1
[ "$?" = 42 ]
rm "$scratch/apt-get"
stub apk 'echo "$*" >> "$LOG"'
run_check curl mktemp
grep -Fx 'add --no-cache curl ca-certificates coreutils' "$LOG"
stub id 'echo 1001'
if run_check bash; then exit 1; fi
rm "$scratch/apk"
if run_check curl; then exit 1; fi
stub curl 'exit 0'
stub bash 'exit 0'
run_check curl bash
