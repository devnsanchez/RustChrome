param([Parameter(Mandatory)][string]$Sandbox,
      [ValidateSet('Sillage','Avant','Projet')][string]$Build='Sillage')

# Only RustPilot launches the application. The installed Sillage launcher normally
# registers its native host in HKCU at startup, even with a temporary LOCALAPPDATA.
# Restore the previous value immediately after the CLI confirms its native pipe.
$ErrorActionPreference = 'Stop'
$directory = Get-Item -LiteralPath $Sandbox
$cache = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\.cache'))
if (($directory.Parent.FullName -ne $cache) -or ($directory.Name -notmatch '^edge-bench-[a-zA-Z0-9_-]+$') -or
    ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected working directory' }
$cli = Join-Path $env:USERPROFILE '.cargo\bin\rustpilot.exe'
$original = Join-Path $env:LOCALAPPDATA 'Programs\RustChrome\RustChrome.exe'
if (!(Test-Path -LiteralPath $original)) { $original = Join-Path $env:LOCALAPPDATA 'Programs\Sillage\RustChrome.exe' }
if ($Build -eq 'Avant') { $original = Join-Path $cache 'bench-reference\Sillage.exe' }
if ($Build -eq 'Projet') { $original = Join-Path $cache 'gnu\release\rustchrome.exe' }
$isolated = Join-Path $directory.FullName 'Programs\Sillage\RustChrome.exe'
function Get-LauncherDigest([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($Path))) }
    finally { $sha.Dispose() }
}
if ((Get-LauncherDigest $original) -ne (Get-LauncherDigest $isolated)) {
    throw 'The launcher differs from the selected build'
}
$key = 'HKCU:\Software\Chromium\NativeMessagingHosts\fr.sillage.browser'
$saved = (Get-Item -LiteralPath $key).GetValue('')
if ($saved -ne (Join-Path $env:LOCALAPPDATA 'Sillage\native.json')) { throw 'Unrecognized host' }
$temporary = Join-Path $directory.FullName 'Sillage\native.json'
$state = & $cli status sillage | ConvertFrom-Json
if (!$state.installed -or $state.online -or $state.running) { throw 'Sillage is in use' }
try {
    $env:LOCALAPPDATA = $directory.FullName
    & $cli start sillage
    if ($LASTEXITCODE -ne 0) { throw 'RustPilot start failed' }
} finally {
    $registration = Get-Item -LiteralPath $key
    if ($registration.GetValue('') -eq $temporary) {
        Set-Item -LiteralPath $key -Value $saved
    }
    if ((Get-Item -LiteralPath $key).GetValue('') -ne $saved) { throw 'Unexpected change to native host' }
}
