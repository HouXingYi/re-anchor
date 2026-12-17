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
New-Item -ItemType Directory -Path $folder | Out-Null
$temp = '/tmp/ra-' + [guid]::NewGuid().ToString('N') + '.sql'
try {
    if ($wasRunning) { Invoke-Stack @('stop','--timeout','60','server') | Out-Null }
    if ((Invoke-Engine @('inspect','--format','{{.State.Running}}',$server)) -ne 'false') {
        throw 'Unable to establish an idle maintenance window.'
    }
    $schema = Get-Scalar 'SELECT version FROM flyway_schema_history WHERE success=1 AND version IS NOT NULL ORDER BY installed_rank DESC LIMIT 1'
    if ($schema -cnotin @('5','6','7','8')) { throw 'This backup tool requires schema V5 through V8.' }
    $counts = Get-Inventory $schema
    $options = 'mysqldump --protocol=socket -u ra_app --default-character-set=utf8mb4 --single-transaction --quick --hex-blob --max-allowed-packet=64M --no-tablespaces --set-gtid-purged=OFF --skip-add-drop-table --skip-add-locks '
    $dumpCommand = $options + 're_anchor > ' + $temp
    if ($schema -in @('6','7','8')) {
        # Keep the session table definition but never transfer login sessions.
        $dumpCommand = $options + '--ignore-table=re_anchor.login_session re_anchor > ' + $temp +
            ' && ' + $options + '--no-data re_anchor login_session >> ' + $temp
    }
    Invoke-Database ('set -C; ' + $dumpCommand) | Out-Null
    $dump = Join-Path $folder 're_anchor.sql'
    Invoke-Engine @('cp',($db + ':' + $temp),$dump) | Out-Null
    $batch = [ordered]@{
        format=2; database='re_anchor'; sourceProject=$ProjectName; createdAt=[DateTime]::UtcNow.ToString('o')
        schemaVersion=$schema; images=$images; dumpSha256=(Get-FileDigest $dump); counts=$counts
    }
    $json = $batch | ConvertTo-Json -Depth 6
    [IO.File]::WriteAllText((Join-Path $folder 'manifest.json'),$json,[Text.UTF8Encoding]::new($false))
    $null = Test-Batch $folder
    Write-Host "Backup verified. Schema $schema, $($counts.protected_target) targets with snapshots."
} finally {
    try { Invoke-Stack @('exec','-T','db','rm','-f',$temp) | Out-Null }
    finally {
        if ($wasRunning -and !$KeepStopped) { Invoke-Stack @('start','server') | Out-Null }
    }
}
