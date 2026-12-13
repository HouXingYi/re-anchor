$ErrorActionPreference = 'Stop'
$dir = Join-Path $PSScriptRoot 'secrets'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
foreach ($name in 'db_admin','db_app','model_key') {
    $namePath = Join-Path $dir $name
    if (Test-Path -LiteralPath $namePath) { continue }
    $value = ''
    if ($name -ne 'model_key') {
        $buffer = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
        $value = [Convert]::ToBase64String($buffer)
    }
    $stream = [System.IO.File]::Open($namePath,[System.IO.FileMode]::CreateNew)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($value)
        $stream.Write($bytes,0,$bytes.Length)
    } finally { $stream.Dispose() }
}
Write-Host 'Local secret files ready. Existing files were preserved.'
