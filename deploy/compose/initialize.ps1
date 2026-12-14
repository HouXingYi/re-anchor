$ErrorActionPreference = 'Stop'
$dir = Join-Path $PSScriptRoot 'secrets'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
foreach ($name in 'db_admin','db_app') {
    $namePath = Join-Path $dir $name
    if (Test-Path -LiteralPath $namePath) { continue }
    $buffer = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
    $value = [Convert]::ToBase64String($buffer)
    $stream = [System.IO.File]::Open($namePath,[System.IO.FileMode]::CreateNew)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($value)
        $stream.Write($bytes,0,$bytes.Length)
    } finally { $stream.Dispose() }
}
$keys = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) '.secrets'
New-Item -ItemType Directory -Path $keys -Force | Out-Null
$path = Join-Path $keys 'kimi.key'
if (-not (Test-Path -LiteralPath $path)) {
    [System.IO.File]::Open($path,[System.IO.FileMode]::CreateNew).Dispose()
}
Write-Host 'Local secret files ready. Existing files were preserved.'
