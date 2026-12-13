$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$result = @{ state = 'unavailable'; windows = @() }
function Add-Window($name, $percent, $reset) {
    if ($null -eq $percent -or $percent -is [string] -or $percent -is [bool] -or $percent -lt 0 -or $percent -gt 100) { return }
    $result.windows += @{ name = $name; percent = $percent; reset = $reset }
}
try {
    $headers = @{}
    if ($env:WINCMUX_PROBE_TOOL -eq 'codex') {
        $dir = $env:CODEX_HOME
        if (!$dir) { $dir = Join-Path $env:USERPROFILE '.codex' }
        $auth = Get-Content -Raw -LiteralPath (Join-Path $dir 'auth.json') | ConvertFrom-Json
        $token = $auth.tokens.access_token
        if ($auth.tokens.account_id) { $headers['ChatGPT-Account-Id'] = $auth.tokens.account_id }
        $endpoint = 'https://chatgpt.com/backend-api/wham/usage'
    } else {
        $dir = $env:CLAUDE_CONFIG_DIR
        if (!$dir) { $dir = Join-Path $env:USERPROFILE '.claude' }
        $token = $env:CLAUDE_CODE_OAUTH_TOKEN
        if (!$token) {
            $auth = Get-Content -Raw -LiteralPath (Join-Path $dir '.credentials.json') | ConvertFrom-Json
            $token = $auth.claudeAiOauth.accessToken
        }
        $endpoint = 'https://api.anthropic.com/api/oauth/usage'
        $headers['anthropic-beta'] = 'oauth-2025-04-20'
    }
    if ($token) {
        $headers.Authorization = "Bearer $token"
        $reply = Invoke-RestMethod -Uri $endpoint -Headers $headers -MaximumRedirection 0 -TimeoutSec 8
        if ($env:WINCMUX_PROBE_TOOL -eq 'codex') {
            foreach ($window in @($reply.rate_limit.primary_window,$reply.rate_limit.secondary_window)) {
                Add-Window $window.limit_window_seconds $window.used_percent $window.reset_at
            }
        } else {
            foreach ($property in $reply.psobject.Properties) {
                Add-Window $property.Name $property.Value.utilization $property.Value.resets_at
            }
        }
        if ($result.windows.Count) { $result.state = 'ok' }
    }
} catch {
    $response = $_.Exception.Response
    switch ([int]$response.StatusCode) {
        401 { $result.state = 'expired' }
        403 { $result.state = 'forbidden' }
        429 {
            $result.state = 'limited'
            $delay = $response.Headers['Retry-After']
            $seconds = 0
            $date = [DateTimeOffset]::MinValue
            if ([int]::TryParse($delay,[ref]$seconds)) { $result.retry_after = $seconds }
            elseif ([DateTimeOffset]::TryParse($delay,[ref]$date)) { $result.retry_after = [Math]::Ceiling(($date - [DateTimeOffset]::UtcNow).TotalSeconds) }
        }
        default { $result.state = 'unavailable' }
    }
}
$result | ConvertTo-Json -Depth 4 -Compress
