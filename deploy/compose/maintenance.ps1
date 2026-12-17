# Internal helpers. Only public metadata is returned to the caller.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-Engine {
    param([string[]]$Arguments)
    $result = & docker @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed ($($Arguments[0])). Check the local daemon and service state." }
    return $result
}

function Invoke-Stack {
    param([string[]]$Arguments)
    Invoke-Engine (@('compose','--project-name',$ProjectName,'--file',(Join-Path $PSScriptRoot 'compose.yaml')) + $Arguments)
}

function Get-ServiceContainer {
    param([string]$Service)
    $container = @(Invoke-Stack @('ps','--all','--quiet',$Service))
    if ($container.Count -ne 1 -or $container[0] -notmatch '^[a-f0-9]{12,64}$') { throw "Expected a single $Service container." }
    return $container[0]
}

function Invoke-Database {
    param([string]$Command)
    # No credential crosses to the host, the SQL client inherits it in the db container.
    $script = 'set -eu; umask 077; export MYSQL_PWD="$(cat /run/secrets/db_app)"; ' + $Command
    Invoke-Stack @('exec','-T','db','sh','-c',$script)
}

function Get-Scalar {
    param([string]$Sql)
    $result = @(Invoke-Database ('mysql --protocol=socket -u ra_app -N -B re_anchor -e "' + $Sql + '"'))
    if ($result.Count -ne 1) { throw 'Unexpected SQL result.' }
    $result[0]
}

# Names are deliberately fixed. Never pass table names from a backup manifest to SQL.
$BusinessTables = @('environment','access_policy','url_rule','protected_target','target_snapshot',
                    'appearance_event','healing_todo','lab_sample','lab_report')
function Get-Inventory {
    param([string]$SchemaVersion)
    $counts = [ordered]@{}
    $tables = $BusinessTables
    if ($SchemaVersion -in @('6','7','8')) { $tables += 'app_user' }
    if ($SchemaVersion -in @('7','8')) { $tables += 'bookmark' }
    foreach ($table in $tables) {
        $counts[$table] = Get-Scalar ('SELECT COUNT(*) FROM ' + $table)
    }
    if ($counts.target_snapshot -ne $counts.protected_target) { throw 'Target and snapshot counts differ.' }
    return $counts
}

function Get-FileDigest {
    param([string]$Path)
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint -or $file.Length -le 0) {
        throw 'Missing, empty or linked backup file.'
    }
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Test-Batch {
    param([string]$Folder)
    $dir = Get-Item -Force -LiteralPath $Folder
    if (!$dir.PSIsContainer -or $dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Expected a regular directory.' }
    $manifest = Join-Path $Folder 'manifest.json'
    $null = Get-FileDigest $manifest
    $batch = Get-Content -Raw -LiteralPath $manifest -Encoding UTF8 | ConvertFrom-Json
    if ($batch.format -ne 2 -or $batch.database -cne 're_anchor' -or $batch.schemaVersion -cnotin @('5','6','7','8') -or
        $batch.dumpSha256 -cnotmatch '^[a-f0-9]{64}$' -or
        (Get-FileDigest (Join-Path $Folder 're_anchor.sql')) -cne $batch.dumpSha256) { throw 'Invalid manifest or SQL checksum.' }
    foreach ($service in 'server','db','agent') {
        if ($batch.images.$service.id -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Invalid image inventory.' }
    }
    $tables = $BusinessTables
    if ($batch.schemaVersion -in @('6','7','8')) { $tables += 'app_user' }
    if ($batch.schemaVersion -in @('7','8')) { $tables += 'bookmark' }
    foreach ($table in $tables) {
        if ($batch.counts.$table -notmatch '^[0-9]+$') { throw 'Invalid table row count in manifest.' }
    }
    if ($batch.counts.target_snapshot -ne $batch.counts.protected_target) { throw 'Target and snapshot counts differ.' }
    return $batch
}

function Assert-FreshProject {
    param([string]$Name)
    if ($Name -cnotmatch '^re-anchor-restore-[a-z0-9][a-z0-9-]{0,38}$') {
        throw 'Choose a fresh project name beginning with re-anchor-restore-.'
    }
    foreach ($kind in 'container','network','volume') {
        $options = @($kind,'ls','--quiet','--filter',"label=com.docker.compose.project=$Name")
        if ($kind -eq 'container') { $options += '--all' }
        if (@(Invoke-Engine $options).Count) { throw "Target project already contains a $kind. Restore refused." }
    }
    $volumes = @(Invoke-Engine @('volume','ls','--format','{{.Name}}'))
    if ($volumes -contains ($Name + '_mysql_data')) { throw 'Target volume already exists. Restore refused.' }
}
