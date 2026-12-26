param([string]$ProfileId, [string]$Prompt)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Prompt)) { throw 'Supply -Prompt for a read-only Cursor request.' }
$parsed = [guid]::Empty
if (-not [guid]::TryParseExact($ProfileId, 'D', [ref]$parsed)) { throw 'Use a Cursor UUID from wincmux_list_account_profiles.' }
$id = $parsed.ToString()
$base = $(if ($env:WINCMUX_TAURI_DATA_DIR) { $env:WINCMUX_TAURI_DATA_DIR } else { Join-Path $env:USERPROFILE '.wincmux' })
$dir = Join-Path $base "accounts\cursor-agent\$id"
if (-not (Test-Path -LiteralPath $dir -PathType Container)) { throw 'Cursor profile not found. Check wincmux_list_account_profiles for this workspace.' }
$found = Get-Command -Name 'cursor-agent.ps1' -ErrorAction SilentlyContinue
$cli = if ($found) { $found.Source } else { Join-Path $env:LOCALAPPDATA 'cursor-agent\cursor-agent.ps1' }
if (-not $cli -or -not (Test-Path -LiteralPath $cli)) { throw 'Cursor CLI not installed.' }
$keys = @('CURSOR_CONFIG_DIR', 'APPDATA', 'XDG_CONFIG_HOME', 'CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN', 'CURSOR_API_KEY_FILE')
$prev = @{}
foreach ($key in $keys) { $prev[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
try {
  $env:CURSOR_CONFIG_DIR = $dir
  $env:APPDATA = Join-Path $dir 'roaming'
  $env:XDG_CONFIG_HOME = Join-Path $dir 'xdg'
  foreach ($key in @('CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN', 'CURSOR_API_KEY_FILE')) {
    Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue
  }
  & $cli --mode ask --print --output-format text '--' $Prompt
  if ($LASTEXITCODE -ne 0) { throw "Cursor exited with $LASTEXITCODE. Check wincmux_list_account_profiles (provider cursor-agent) and retry with -ProfileId." }
} finally {
  foreach ($key in $keys) {
    if ($null -eq $prev[$key]) { Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue }
    else { Set-Item -LiteralPath "Env:$key" -Value $prev[$key] }
  }
}
