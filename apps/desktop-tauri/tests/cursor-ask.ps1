$CursorAsk = Join-Path $PSScriptRoot '..\scripts\cursor-ask.ps1'
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('wincmux-cursor-ask-' + [guid]::NewGuid().ToString())
$id = '01234567-89ab-cdef-0123-456789abcdef'
$prof = Join-Path $root "accounts\cursor-agent\$id"
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Path (Join-Path $prof 'roaming'), (Join-Path $prof 'xdg'), $bin | Out-Null
@'
if ($env:CURSOR_API_KEY -or $env:CURSOR_AUTH_TOKEN -or $env:CURSOR_API_KEY_FILE) { exit 11 }
$p = Join-Path $env:WINCMUX_TAURI_DATA_DIR 'accounts\cursor-agent\01234567-89ab-cdef-0123-456789abcdef'
if ($env:CURSOR_CONFIG_DIR -ne $p -or $env:APPDATA -ne (Join-Path $p 'roaming') -or $env:XDG_CONFIG_HOME -ne (Join-Path $p 'xdg')) { exit 12 }
if (($args -join ' ') -notmatch '--mode ask --print --output-format text -- ask-probe-text') { exit 13 }
'probe-ok'
exit 0
'@ | Set-Content -LiteralPath (Join-Path $bin 'cursor-agent.ps1') -Encoding ASCII
$old = @{ PATH = $env:PATH; DATA = $env:WINCMUX_TAURI_DATA_DIR; KEY = $env:CURSOR_API_KEY; TOK = $env:CURSOR_AUTH_TOKEN; FILE = $env:CURSOR_API_KEY_FILE }
try {
  $env:PATH = "$bin;$($old.PATH)"
  $env:WINCMUX_TAURI_DATA_DIR = $root
  $env:CURSOR_API_KEY = 'x'; $env:CURSOR_AUTH_TOKEN = 'y'; $env:CURSOR_API_KEY_FILE = 'z'
  $reply = & $CursorAsk -ProfileId $id -Prompt 'ask-probe-text'
  if ($reply -ne 'probe-ok' -or $env:CURSOR_API_KEY -ne 'x' -or $env:CURSOR_AUTH_TOKEN -ne 'y' -or $env:CURSOR_API_KEY_FILE -ne 'z') { throw 'Environment mismatch' }
  foreach ($bad in @('..\other', [guid]::NewGuid().ToString())) {
    $rejected = $false
    try { & $CursorAsk -ProfileId $bad -Prompt 'ask-probe-text' } catch { $rejected = $_.Exception.Message.Contains('list_account_profiles') }
    if (!$rejected) { throw 'Expected profile rejection' }
  }
  'Cursor account isolation OK'
} finally {
  $env:PATH = $old.PATH
  $env:WINCMUX_TAURI_DATA_DIR = $old.DATA
  $env:CURSOR_API_KEY = $old.KEY
  $env:CURSOR_AUTH_TOKEN = $old.TOK
  $env:CURSOR_API_KEY_FILE = $old.FILE
  Remove-Item -LiteralPath (Join-Path $bin 'cursor-agent.ps1')
  foreach ($item in @("$prof\roaming","$prof\xdg",$prof,"$root\accounts\cursor-agent","$root\accounts",$bin,$root)) {
    [System.IO.Directory]::Delete($item)
  }
}
