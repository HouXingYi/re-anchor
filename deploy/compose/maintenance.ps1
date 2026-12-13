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

function Get-SnapshotKeys {
    $entries = @(Invoke-Database 'mysql --protocol=socket -u ra_app -N -B re_anchor -e "SELECT LOWER(HEX(digest)) FROM snapshot_blob ORDER BY digest"')
    foreach ($entry in $entries) {
        if ($entry -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid snapshot digest in database.' }
        $entry
    }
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
    foreach ($path in @($Folder,(Join-Path $Folder 'snapshots'))) {
        $dir = Get-Item -Force -LiteralPath $path
        if (!$dir.PSIsContainer -or $dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Expected a regular directory.' }
    }
    $manifest = Join-Path $Folder 'manifest.json'
    $null = Get-FileDigest $manifest
    $batch = Get-Content -Raw -LiteralPath $manifest -Encoding UTF8 | ConvertFrom-Json
    if ($batch.format -ne 1 -or $batch.database -cne 're_anchor' -or $batch.schemaVersion -notmatch '^[0-9.]+$' -or
        $batch.dumpSha256 -cnotmatch '^[a-f0-9]{64}$' -or
        (Get-FileDigest (Join-Path $Folder 're_anchor.sql')) -cne $batch.dumpSha256) { throw 'Invalid manifest or SQL checksum.' }
    foreach ($service in 'server','db','agent') {
        if ($batch.images.$service.id -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Invalid image inventory.' }
    }
    if ($batch.snapshots -isnot [array]) { throw 'Invalid snapshot inventory.' }
    $keys = @{}
    foreach ($key in $batch.snapshots) {
        if ($key -cnotmatch '^[a-f0-9]{64}$' -or $keys.ContainsKey($key)) { throw 'Invalid or duplicate snapshot identifier.' }
        $keys[$key] = $true
        if ((Get-FileDigest (Join-Path $Folder "snapshots/$key.json")) -cne $key) { throw 'Snapshot checksum mismatch.' }
    }
    if (@(Get-ChildItem -Force -LiteralPath (Join-Path $Folder 'snapshots')).Count -ne $keys.Count) { throw 'Unexpected snapshot files.' }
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
    foreach ($volume in 'mysql_data','snapshots') {
        if ($volumes -contains ($Name + '_' + $volume)) { throw 'Target volume already exists. Restore refused.' }
    }
}
