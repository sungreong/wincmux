$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$email = $null
$signedOut = $false
if ($env:WINCMUX_PROBE_TOOL -eq 'cursor-agent') {
    $cli = Get-Command cursor-agent -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$cli) {
        @{ authenticated = $false; state = 'cli_missing' } | ConvertTo-Json -Compress
        return
    }
    $env:NO_COLOR = '1'
    $output = (& $cli.Source status 2>&1 | Out-String)
    @{ cursor_status = $output } | ConvertTo-Json -Compress
    return
}
if (!(Get-Command $env:WINCMUX_PROBE_TOOL -ErrorAction SilentlyContinue)) {
    @{ authenticated = $false; state = 'cli_missing' } | ConvertTo-Json -Compress
    return
}
if ($env:WINCMUX_PROBE_TOOL -eq 'claude') {
    $raw = claude auth status --json 2>$null
    $connected = $LASTEXITCODE -eq 0
    if ($raw) {
        $status = $raw | ConvertFrom-Json
        $signedOut = $status.loggedIn -eq $false
        $connected = $connected -and !$signedOut
        $email = $status.email
        $quotaScope = $status.orgId
    }
} else {
    $ErrorActionPreference = 'Continue'
    $raw = codex login status 2>&1
    $connected = $LASTEXITCODE -eq 0
    $signedOut = !$connected -and (($raw | Out-String).Trim() -eq 'Not logged in')
    if ($connected) {
        $dir = $env:CODEX_HOME
        if (!$dir) { $dir = Join-Path $env:USERPROFILE '.codex' }
        try {
            $tokens = (Get-Content -Raw -LiteralPath (Join-Path $dir 'auth.json') -ErrorAction Stop | ConvertFrom-Json).tokens
            $quotaScope = $tokens.account_id
            $jwt = $tokens.id_token
            $body = $jwt.Split('.')[1].Replace('-','+').Replace('_','/')
            $bytes = [Convert]::FromBase64String($body.PadRight([int]([Math]::Ceiling($body.Length / 4) * 4),'='))
            $email = ([Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json).email
        } catch { $email = $null }
    }
}
$result = @{ authenticated = $connected; email = $email }
if ($signedOut) { $result.state = 'signed_out' }
if ($connected -and $quotaScope -and $email) { $result.quota_scope = $quotaScope }
$result | ConvertTo-Json -Compress
