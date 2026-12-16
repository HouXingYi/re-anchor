[CmdletBinding()]
param([switch]$Check, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$oldPath = $env:PATH
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    if ($env:APPDATA) {
        $nodeDir = Join-Path $env:APPDATA 'nvm\v22.20.0'
        if (Test-Path -LiteralPath (Join-Path $nodeDir 'node.exe')) {
            $env:PATH = "$nodeDir;$env:PATH"
        }
    }
    foreach ($program in 'java','mvn','uv','node','pnpm','podman') { Get-Command $program -ErrorAction Stop | Out-Null }
    node -e "const [m,n]=process.versions.node.split('.').map(Number); if(m<22||(m===22&&n<12))process.exit(1)"
    if ($LASTEXITCODE) { throw 'Node.js 22.12 or later is required.' }
    if (-not $Check -and -not $SkipBuild) {
        node deploy/dev.mjs start
        if ($LASTEXITCODE) { throw 'Development session failed' }
        return
    }
    if (-not $SkipBuild) {
        pnpm install --frozen-lockfile
        if ($LASTEXITCODE) { throw 'pnpm install failed' }
        pnpm --filter '@re-anchor/desktop' exec install-electron
        if ($LASTEXITCODE) { throw 'Electron installation failed' }
        pnpm build
        if ($LASTEXITCODE) { throw 'Desktop build failed' }
        uv sync --project re-anchor-agent --frozen
        if ($LASTEXITCODE) { throw 'Python setup failed' }
        node deploy/verify-server.mjs
        if ($LASTEXITCODE) { throw 'Java build failed' }
    }
    if ($Check) { node deploy/local.mjs --check } else { node deploy/local.mjs }
    if ($LASTEXITCODE) { throw 'Local run failed' }
} finally {
    $env:PATH = $oldPath
    Pop-Location
}
