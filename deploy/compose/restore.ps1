#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$BackupDirectory,
    [string]$ProjectName,
    [switch]$VerifyOnly
)
. (Join-Path $PSScriptRoot 'maintenance.ps1')
$folder = (Resolve-Path -LiteralPath $BackupDirectory).Path
$batch = Test-Batch $folder
if ($VerifyOnly) {
    Write-Host "File checksums verified. Schema $($batch.schemaVersion), $($batch.snapshots.Count) snapshots. No Docker commands executed."
    return
}
if ($ProjectName -eq $batch.sourceProject) { throw 'Cannot restore to the original project.' }
Assert-FreshProject $ProjectName
$config = (Invoke-Stack @('config','--format','json')) -join [Environment]::NewLine | ConvertFrom-Json
foreach ($name in 'mysql_data','snapshots') {
    if ($config.volumes.$name.name -cne ($ProjectName + '_' + $name)) { throw 'Unexpected volume mapping.' }
}
foreach ($service in 'db','server','agent') {
    $imageName = $config.services.$service.image
    $identity = Invoke-Engine @('image','inspect','--format','{{.Id}}',$imageName)
    if ($identity -cne $batch.images.$service.id) { throw "Load the backed-up $service image before restoring." }
}
# Never start the business writer during import. Existing projects are not touched.
Assert-FreshProject $ProjectName
Invoke-Stack @('up','-d','--wait','--pull','never','--no-build','db') | Out-Null
$db = Get-ServiceContainer 'db'
$volume = Invoke-Engine @('inspect','--format','{{range .Mounts}}{{if eq .Destination "/var/lib/mysql"}}{{.Name}}{{end}}{{end}}',$db)
if ($volume -cne ($ProjectName + '_mysql_data')) { throw 'Database is not using the expected new volume.' }
$empty = "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='re_anchor'"
if ((Get-Scalar $empty) -ne '0') { throw 'Database already contains tables. No import attempted.' }
$tree = Join-Path $folder 'snapshots'
# Run as the server image's own unprivileged user. The source bind mount is read-only.
$copy = 'set -eu; cd /data/snapshots; test -z "$(ls -A)"; set -C; for f in /restore/*.json; do [ -f "$f" ] || continue; n=$(basename "$f" .json); cat "$f" > "$n.json"; printf "%s  %s\n" "$n" "$n.json" | sha256sum -c - >/dev/null; done'
Invoke-Stack @('run','--rm','-T','--no-deps','--pull','never','--entrypoint','/bin/sh','-v',($tree + ':/restore:ro'),'server','-c',$copy) | Out-Null
$temp = '/tmp/ra-' + [guid]::NewGuid().ToString('N') + '.sql'
try {
    Invoke-Engine @('cp',(Join-Path $folder 're_anchor.sql'),($db + ':' + $temp)) | Out-Null
    $verify = 'printf "%s  %s\n" ' + $batch.dumpSha256 + ' ' + $temp + ' | sha256sum -c - >/dev/null; '
    if ((Get-Scalar $empty) -ne '0') { throw 'Database became nonempty. No import attempted.' }
    Invoke-Database ($verify + 'mysql --protocol=socket -u ra_app --default-character-set=utf8mb4 re_anchor < ' + $temp) | Out-Null
    $schema = Get-Scalar 'SELECT version FROM flyway_schema_history WHERE success=1 AND version IS NOT NULL ORDER BY installed_rank DESC LIMIT 1'
    $keys = @(Get-SnapshotKeys)
    if ($schema -cne $batch.schemaVersion -or ($keys -join ',') -cne ($batch.snapshots -join ',')) {
        throw 'Restored database and backup metadata differ. Keep this project isolated.'
    }
    foreach ($table in 'revision','grant_record','pending_run','snapshot_blob') {
        $count = Get-Scalar ('SELECT COUNT(*) FROM ' + $table)
        Write-Host "$table rows = $count"
    }
    Write-Host "Restored and verified $ProjectName. The application remains stopped. Review before switching projects."
} finally {
    Invoke-Stack @('exec','-T','db','rm','-f',$temp) | Out-Null
}
