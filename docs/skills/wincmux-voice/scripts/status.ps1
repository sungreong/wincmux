$ErrorActionPreference = 'Stop'
$bundle = Join-Path $PSScriptRoot 'voice-assets.json'
if (Test-Path -LiteralPath $bundle) {
    $spec = Get-Content -Raw -LiteralPath $bundle | ConvertFrom-Json
    $folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "$($spec.identifier)/voice-model"
    foreach ($asset in $spec.assets) {
        $path = Join-Path $folder $asset.file
        $status = 'missing'
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $status = 'mismatch'
            if ((Get-Item -LiteralPath $path).Length -eq $asset.size -and
                (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -eq $asset.sha256) {
                $status = 'verified'
            }
        }
        [pscustomobject]@{ File = $asset.file; Status = $status }
    }
    return
}
$source = Join-Path $PSScriptRoot '../../../../apps/desktop-tauri/src-tauri'
$identifier = (Get-Content -Raw -LiteralPath (Join-Path $source 'tauri.conf.json') | ConvertFrom-Json).identifier
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "$identifier/voice-model"
$manifest = Get-Content -Raw -LiteralPath (Join-Path $source 'src/voice_model.rs')
$assets = [regex]::Matches(($manifest -split '#\[cfg\(test\)\]')[0], '(?s)file: "([a-z0-9_.]+)",\s+url: "[^"]+",\s+sha256: "([0-9a-f]{64})",\s+size: ([0-9_]+)')
if ($assets.Count -ne 3) { throw 'Unexpected model manifest' }
foreach ($asset in $assets) {
    $name = $asset.Groups[1].Value
    $path = Join-Path $folder $name
    $status = 'missing'
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        $status = 'mismatch'
        if ((Get-Item -LiteralPath $path).Length -eq [long]$asset.Groups[3].Value.Replace('_','') -and
            (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -eq $asset.Groups[2].Value) {
            $status = 'verified'
        }
    }
    [pscustomobject]@{ File = $name; Status = $status }
}
