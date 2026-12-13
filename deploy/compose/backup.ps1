#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutDirectory,
    [ValidatePattern('^[a-z0-9][a-z0-9_-]*$')][string]$ProjectName = 're-anchor',
    [switch]$KeepStopped
)
. (Join-Path $PSScriptRoot 'maintenance.ps1')
$folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDirectory)
if (Test-Path -LiteralPath $folder) { throw 'A backup directory must be new.' }
$images = [ordered]@{}
foreach ($service in 'db','server','agent') {
    $container = Get-ServiceContainer $service
    $images[$service] = [ordered]@{
        name = Invoke-Engine @('inspect','--format','{{.Config.Image}}',$container)
        id = Invoke-Engine @('inspect','--format','{{.Image}}',$container)
    }
}
$db = Get-ServiceContainer 'db'
$server = Get-ServiceContainer 'server'
$wasRunning = (Invoke-Engine @('inspect','--format','{{.State.Running}}',$server)) -eq 'true'
$guard = 'SELECT COUNT(*) FROM browser_control WHERE active_run IS NOT NULL'
if ((Get-Scalar $guard) -ne '0') { throw 'Finish or review the active run before backup.' }
New-Item -ItemType Directory -Path $folder | Out-Null
$tree = (New-Item -ItemType Directory -Path (Join-Path $folder 'snapshots')).FullName
$temp = '/tmp/ra-' + [guid]::NewGuid().ToString('N') + '.sql'
try {
    if ($wasRunning) { Invoke-Stack @('stop','--timeout','60','server') | Out-Null }
    if ((Invoke-Engine @('inspect','--format','{{.State.Running}}',$server)) -ne 'false' -or (Get-Scalar $guard) -ne '0') {
        throw 'Unable to establish an idle maintenance window.'
    }
    $schema = Get-Scalar 'SELECT version FROM flyway_schema_history WHERE success=1 AND version IS NOT NULL ORDER BY installed_rank DESC LIMIT 1'
    $keys = @(Get-SnapshotKeys)
    Invoke-Database ('set -C; mysqldump --protocol=socket -u ra_app --default-character-set=utf8mb4 --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --skip-add-drop-table --skip-add-locks re_anchor > ' + $temp) | Out-Null
    $dump = Join-Path $folder 're_anchor.sql'
    Invoke-Engine @('cp',($db + ':' + $temp),$dump) | Out-Null
    foreach ($key in $keys) {
        $file = Join-Path $tree "$key.json"
        Invoke-Engine @('cp',($server + ':/data/snapshots/' + $key + '.json'),$file) | Out-Null
        if ((Get-FileDigest $file) -cne $key) { throw 'Snapshot does not match database reference.' }
    }
    $batch = [ordered]@{
        format=1; database='re_anchor'; sourceProject=$ProjectName; createdAt=[DateTime]::UtcNow.ToString('o')
        schemaVersion=$schema; images=$images; dumpSha256=(Get-FileDigest $dump); snapshots=$keys
    }
    $json = $batch | ConvertTo-Json -Depth 6
    [IO.File]::WriteAllText((Join-Path $folder 'manifest.json'),$json,[Text.UTF8Encoding]::new($false))
    $null = Test-Batch $folder
    Write-Host "Backup verified. Schema $schema, $($keys.Count) snapshots."
} finally {
    try { Invoke-Stack @('exec','-T','db','rm','-f',$temp) | Out-Null }
    finally {
        if ($wasRunning -and !$KeepStopped) { Invoke-Stack @('start','server') | Out-Null }
    }
}
