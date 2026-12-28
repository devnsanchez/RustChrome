#requires -Version 7.0
# Windows x64 CI. Build from a clean checkout and leave packaging to the workflow.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Push-Location -LiteralPath $root
try {
    $outDir = Join-Path $root 'update-out'
    if (Test-Path -LiteralPath $outDir) {
        $dir = Get-Item -LiteralPath $outDir -Force
        if (!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-ChildItem -LiteralPath $outDir -Force | Select-Object -First 1)) {
            throw 'Expected an empty update-out directory.'
        }
    }
    $target = 'x86_64-pc-windows-msvc'
    . "$PSScriptRoot\ReleasePaths.ps1"
    Invoke-RustChromeReleaseBuild -CargoArguments @('--bin','rustchrome','--target',$target,'--target-dir','target')
    & node.exe "$PSScriptRoot\check-release-paths.cjs" "target\$target\release\rustchrome.exe"
    if ($LASTEXITCODE) { throw 'Launcher failed the release path check.' }
    $null = [IO.Directory]::CreateDirectory($outDir)
    Copy-Item -LiteralPath "target\$target\release\rustchrome.exe" -Destination "$outDir\RustChrome.exe"
    # Ship the complete checked-in extension only. The matching browser engine must already be installed.
    $files = @(git ls-files -- extension/)
    if ($LASTEXITCODE -ne 0 -or 'extension/manifest.json' -notin $files) {
        throw 'Missing extension source files.'
    }
    foreach ($file in $files) {
        $dest = Join-Path $outDir $file
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
        Copy-Item -LiteralPath $file -Destination $dest
    }
    $manifest = Get-Content -LiteralPath "$outDir\extension\manifest.json" -Raw -Encoding utf8 | ConvertFrom-Json
    if ($manifest.version_name -ne (Get-Item -LiteralPath "$outDir\RustChrome.exe").VersionInfo.ProductVersion) {
        throw 'The extension and RustChrome must use the same release version.'
    }
} finally {
    Pop-Location
}
