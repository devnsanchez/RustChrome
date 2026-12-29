# Verify archives without launching the installer, its uninstaller or the browser.
[CmdletBinding()]
param(
    [string] $SourceDir,
    [string] $Installer,
    [switch] $WithUpdater
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (![string]$SourceDir) {$SourceDir=Join-Path $PSScriptRoot '..\dist\RustChrome'}
if (![string]$Installer) {$Installer=Join-Path $PSScriptRoot '..\dist\RustChrome-Setup-0.4.11-x64.exe'}
$source = (Resolve-Path -LiteralPath $SourceDir).ProviderPath.TrimEnd('\')
$setup = (Resolve-Path -LiteralPath $Installer).ProviderPath
$work = Join-Path $PSScriptRoot '.cache'
$sevenZip = Join-Path $work '7zip'
$stage = Join-Path $work ('verify-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Force -Path $sevenZip
$archive = Join-Path $work '7z2606-x64.exe'
if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
    $url = 'https://github.com/ip7z/7zip/releases/download/26.06/7z2606-x64.exe'
    & curl.exe --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --retry 2 -o $archive $url
    if ($LASTEXITCODE -ne 0) { throw 'Could not download the 7-Zip archive.' }
}
if ((Get-FileHash -LiteralPath $archive).Hash -ne '9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec') {
    throw 'Incorrect 7-Zip archive hash.'
}
& tar.exe -xf $archive -C $sevenZip '7z.exe' '7z.dll' 'License.txt'
if ($LASTEXITCODE -ne 0) { throw 'Could not extract 7-Zip.' }
$expected = (Get-Content -LiteralPath ($setup+'.sha256') -Raw).Split(' ')[0]
if ((Get-FileHash -LiteralPath $setup).Hash -ne $expected) { throw 'Incorrect setup SHA-256.' }
try {
    & (Join-Path $sevenZip '7z.exe') x -y "-o$stage" $setup | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Setup extraction failed.' }
    $files = @(Get-ChildItem -LiteralPath $source -Force -Recurse -File)
    foreach ($file in $files) {
        $path = Join-Path $stage $file.FullName.Substring($source.Length+1)
        if ((Get-FileHash -LiteralPath $path).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
            throw "Payload mismatch: $path"
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $stage 'Uninstall.exe') -PathType Leaf)) {
        throw 'Missing uninstaller.'
    }
    if ((Get-FileHash -LiteralPath (Join-Path $stage 'LICENCE-APPLICATION.txt')).Hash -cne
        (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot '..\LICENSE')).Hash) {
        throw 'Installer is missing the original application license.'
    }
    $helper = Join-Path $stage 'RustChromeUpdate.exe'
    if ((Test-Path -LiteralPath $helper -PathType Leaf) -ne $WithUpdater.IsPresent) {
        throw 'Unexpected updater configuration.'
    }
    if ($WithUpdater -and (Get-FileHash -LiteralPath $helper).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $work 'target\release\RustChromeUpdate.exe')).Hash) {
        throw 'Updater does not match the current build.'
    }
    Write-Output "OK - $($files.Count) application files match, installer SHA-256, uninstaller and updater configuration verified."
} finally {
    # Only the exact, newly generated staging directory directly under packaging/.cache.
    if (Test-Path -LiteralPath $stage -PathType Container) {
        $target = (Resolve-Path -LiteralPath $stage).ProviderPath
        $expectedParent = (Resolve-Path -LiteralPath $work).ProviderPath
        if ($target -ne $stage -or [IO.Path]::GetDirectoryName($target) -ne $expectedParent -or
            [IO.Path]::GetFileName($target) -notmatch '^verify-[0-9a-f]{32}$' -or
            ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Check the staging directory manually: $target"
        }
        Remove-Item -LiteralPath $target -Recurse -Force
    }
}
