param([switch]$CursorChat, [switch]$LiveScope)
$ErrorActionPreference = "Stop"
$fixture = "wincmux-team-" + [guid]::NewGuid().ToString("N")
$keyPath = Join-Path ([IO.Path]::GetTempPath()) ($fixture + ".key")
$id = docker run --rm -d --name $fixture -p "127.0.0.1::22" --entrypoint sleep wincmux-team-ssh-fixture:168 900
if ($LASTEXITCODE -ne 0) { throw "SSH fixture creation failed" }
try {
  $setup = @"
set -eu
umask 077
mkdir -p /root/.ssh /run/sshd
ssh-keygen -A
ssh-keygen -q -t ed25519 -N '' -f /tmp/fixture-key
cp /tmp/fixture-key.pub /root/.ssh/authorized_keys
/usr/sbin/sshd -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no
"@
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($setup.Replace("`r","")))
  docker exec $id sh -c "echo $encoded | base64 -d | sh"
  if ($LASTEXITCODE -ne 0) { throw "SSH fixture initialization failed" }
  docker cp "${id}:/tmp/fixture-key" $keyPath
  if ($LASTEXITCODE -ne 0) { throw "SSH test identity unavailable" }
  $env:WINCMUX_ACTIVITY_SSH_KEY = $keyPath
  $env:WINCMUX_ACTIVITY_SSH_PORT = (docker port $id 22/tcp).Split(":")[-1]
  $fingerprints = docker exec $id sh -c 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub && ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub && ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub'
  $env:WINCMUX_ACTIVITY_SSH_FINGERPRINTS = ($fingerprints | ForEach-Object { $_.Split(" ")[1] }) -join " "
  $env:WINCMUX_ACTIVITY_CONTAINER = $id
  $env:WINCMUX_TEAM_HOOK_TEST = "1"
  if ($CursorChat) {
    node --experimental-websocket "$PSScriptRoot/cursor-ssh-ui.cjs"
  } elseif ($LiveScope) {
    node --experimental-websocket "$PSScriptRoot/team-view-ui.cjs" --remote-live-scope
  } else {
    npm run test:team
  }
  if ($LASTEXITCODE -ne 0) { throw "Team UI verification failed" }
} finally {
  docker stop -t 1 $id | Out-Null
  if (Test-Path -LiteralPath $keyPath) { Remove-Item -LiteralPath $keyPath }
}
