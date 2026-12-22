# Compatibility entry point for Windows. The Node CLI is shared with macOS.
[CmdletBinding()]
param(
    [string]$BuildRoot = $env:RA_KERNEL_ROOT,
    [ValidateSet('All','Doctor','Sync','Restore','Compile','Install')] [string]$Stage = 'All',
    [ValidateRange(1,64)] [int]$Jobs
)
$ErrorActionPreference = 'Stop'
$previousRoot = $env:RA_KERNEL_ROOT
$previousJobs = $env:RA_KERNEL_JOBS
try {
    if ($BuildRoot) { $env:RA_KERNEL_ROOT = $BuildRoot }
    if ($Jobs) { $env:RA_KERNEL_JOBS = $Jobs }
    $action = if ($Stage -eq 'All') { 'build' } else { $Stage.ToLowerInvariant() }
    & node (Join-Path $PSScriptRoot 'scripts/cli.mjs') $action
    if ($LASTEXITCODE -ne 0) { throw "Kernel $action failed ($LASTEXITCODE)" }
} finally {
    $env:RA_KERNEL_ROOT = $previousRoot
    $env:RA_KERNEL_JOBS = $previousJobs
}
