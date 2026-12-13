param(
    [Parameter(Mandatory)][string]$ElectronPath,
    [ValidateSet('frames', 'relay', 'all')][string]$Probe = 'all'
)
$ErrorActionPreference = 'Stop'
$exe = (Get-Item -LiteralPath $ElectronPath -ErrorAction Stop).FullName
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Expected a local Electron executable.' }
$root = Join-Path ([IO.Path]::GetTempPath()) ('re-anchor-' + [guid]::NewGuid().ToString('N'))
$probes = if ($Probe -eq 'all') { 'frames', 'relay' } else { $Probe }
Write-Output "Reports in $root"
$failed = $false
foreach ($name in $probes) {
    $work = New-Item -ItemType Directory -Path (Join-Path $root $name)
    $argsList = @(
        ('"--user-data-dir={0}\profile"' -f $work.FullName),
        "--probe=$name",
        ('"{0}"' -f (Join-Path $PSScriptRoot 'main.cjs'))
    )
    $proc = Start-Process -FilePath $exe -ArgumentList $argsList -WindowStyle Hidden -PassThru -WorkingDirectory $work.FullName -RedirectStandardOutput (Join-Path $work.FullName 'stdout.log') -RedirectStandardError (Join-Path $work.FullName 'stderr.log')
    if (-not $proc.WaitForExit(30000)) {
        Write-Warning "$name exceeded 30 seconds"
        $failed = $true
        continue
    }
    $report = Join-Path $work.FullName 'result.json'
    if (-not (Test-Path -LiteralPath $report)) {
        Write-Warning "$name did not produce a report"
        $failed = $true
        continue
    }
    $result = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
    Write-Output "$name Electron $($result.electron) / Chromium $($result.chrome) | $($result.status) $($result.error)"
    if ($proc.ExitCode -ne 0 -or $result.status -ne 'PASS') { $failed = $true }
}
if ($failed) { exit 1 }
exit 0
