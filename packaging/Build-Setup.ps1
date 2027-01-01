# Windows PowerShell 5.1 / PowerShell 7
[CmdletBinding()]
param(
    [string] $SourceDir,
    [string] $OutputDir,
    [ValidatePattern('^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}$')]
    [string] $Version = '1.0.5',
    [switch] $Fast
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (![string]$SourceDir) {$SourceDir=Join-Path $PSScriptRoot '..\dist\RustChrome'}
if (![string]$OutputDir) {$OutputDir=Join-Path $PSScriptRoot '..\dist'}

$source = (Resolve-Path -LiteralPath $SourceDir).ProviderPath.TrimEnd('\')
$output = [System.IO.Path]::GetFullPath($OutputDir)
$work = Join-Path $PSScriptRoot '.cache'
if ($output -eq $source -or $output.StartsWith(($source + '\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The output directory must be outside of the application bundle.'
}
foreach ($part in $Version.Split('.')) {
    if ([int]$part -gt 65535) { throw 'Each version field must be in the range 0-65535.' }
}
foreach ($path in @($source, $output, $work)) {
    if ($path -match '[$"\r\n]') { throw "Unsupported NSIS build directory: $path" }
}
foreach ($item in @('LICENCE-APPLICATION.txt','RustChrome.exe','engine\Chrome-bin\RustChrome.exe','extension\RustChrome.ico','extension\manifest.json','extension\google.js','extension\licenses\engine.txt','Transfert-Chrome\manifest.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $source $item) -PathType Leaf)) {
        throw "Missing application file: $item"
    }
}
$applicationLicense = Join-Path $source 'LICENCE-APPLICATION.txt'
$reference = Join-Path $PSScriptRoot '..\LICENSE'
if (((Get-Item -LiteralPath $applicationLicense -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Get-FileHash -LiteralPath $applicationLicense).Hash -cne (Get-FileHash -LiteralPath $reference).Hash) {
    throw 'Application license mismatch.'
}
foreach ($exe in @('RustChrome.exe','engine\Chrome-bin\RustChrome.exe','engine\Fjord\Chrome-bin\RustChrome.exe')) {
    $info = (Get-Item -LiteralPath (Join-Path $source $exe)).VersionInfo
    if ($info.ProductName -cne 'RustChrome' -or $info.OriginalFilename -cne 'RustChrome.exe' -or
        $info.FileDescription -cnotlike 'RustChrome*') {
        throw "Unexpected Windows process identity: $exe"
    }
    $stream = [IO.BinaryReader]::new([IO.File]::OpenRead((Join-Path $source $exe)))
    try {
        if ($stream.ReadUInt16() -ne 0x5a4d) { throw "$exe must be a Windows executable." }
        $stream.BaseStream.Position = 60
        $stream.BaseStream.Position = $stream.ReadUInt32()
        if ($stream.ReadUInt32() -ne 0x4550 -or $stream.ReadUInt16() -ne 0x8664) {
            throw "$exe must be x64."
        }
    } finally { $stream.Dispose() }
}
$manifest = Get-Content -LiteralPath (Join-Path $source 'extension\manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.manifest_version -ne 3 -or $manifest.name -cne 'RustChrome') { throw 'The RustChrome Manifest V3 extension is required.' }
$worker = Get-Content -LiteralPath (Join-Path $source 'extension\worker.js') -Raw -Encoding UTF8
if (!$worker.Contains("const nativeHost='fr.sillage.browser'") -or $worker.Contains('fr.rustchrome.fjord')) {
    throw 'Stable native host required.'
}
if ($manifest.version_name -ne $Version -or (Get-Item -LiteralPath (Join-Path $source 'RustChrome.exe')).VersionInfo.ProductVersion -ne $Version) { throw 'Inconsistent RustChrome version.' }
$theme = 'fjord-theme\manifest.json'
if ((Get-FileHash -LiteralPath (Join-Path $source $theme)).Hash -cne
    (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot "..\$theme")).Hash) { throw 'Unexpected Fjord theme.' }
& node.exe "$PSScriptRoot\..\tools\check-release-paths.cjs" "$source\RustChrome.exe"
if ($LASTEXITCODE) { throw 'Launcher failed the release path check.' }

$null = New-Item -ItemType Directory -Force -Path $work, $output
$artifact = Join-Path $output "RustChrome-Setup-$Version-x64.exe"
# The file list is generated from the real bundle, never from an installed profile.
# Emit explicit file names for both directions. Empty directories are removed last.
$files = @(Get-ChildItem -LiteralPath $source -Force -Recurse | Sort-Object FullName)
$install = [Collections.Generic.List[string]]::new()
$uninstall = [Collections.Generic.List[string]]::new()
$directories = [Collections.Generic.List[string]]::new()
$bytes = 0L
$lastDirectory = $null
foreach ($file in $files) {
    $relative = $file.FullName.Substring($source.Length+1)
    if ($relative -notmatch '^(?:(?:engine|extension|Transfert-Chrome)(?:\\|$)|fjord-theme(?:\\manifest\.json)?$|RustChrome\.exe$|LIRE-MOI\.txt$|Licences-Rust\.txt$|LICENCE-APPLICATION\.txt$)' -or
        $relative -match '(^|\\)(?:backup|sauvegarde)[^\\]*(\\|$)' -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $relative -match '[$"\r\n]' -or
        $relative -match '(^|\\)(\.git|\.env(\..*)?|\.cache|User Data|Local State|Cookies|Login Data|native\.json|Uninstall\.exe|(?:Sillage|RustChrome)Update\.exe|Sillage\.exe|chrome\.exe)($|\\)' -or
        $relative -in @('extension\licenses\chromium.txt','extension\sillage.ico') -or
        $relative -match '(^|\\)(sillage-cloud|rustchrome-cloud|client_secret[^\\]*)\.json$' -or
        $relative -match '\.(pfx|p12|key|pem|csv|dpapi|rustspaces|rsbackup)$') {
        throw "Refusing to package this entry: $relative"
    }
    if ($file.PSIsContainer) {
        $directories.Add($relative)
        continue
    }
    $directory = [IO.Path]::GetDirectoryName($relative)
    if ($lastDirectory -ne $directory) {
        if ($directory) { $install.Add(('SetOutPath "$INSTDIR\{0}"' -f $directory)) }
        else { $install.Add('SetOutPath "$INSTDIR"') }
        $lastDirectory = $directory
    }
    $install.Add(('File "{0}"' -f $file.FullName))
    $uninstall.Add(('Delete "$INSTDIR\{0}"' -f $relative))
    $bytes += $file.Length
}
if ($env:SILLAGE_UPDATE_URL -or $env:SILLAGE_UPDATE_KEY) {
    if ($env:SILLAGE_UPDATE_URL -notmatch '^https://' -or
        -not $env:SILLAGE_UPDATE_KEY -or
        [Convert]::FromBase64String($env:SILLAGE_UPDATE_KEY).Length -ne 32) {
        throw 'Set SILLAGE_UPDATE_URL (HTTPS) and SILLAGE_UPDATE_KEY (base64 Ed25519 public key) together.'
    }
    $previousVersion = $env:SILLAGE_INSTALLED_VERSION
    try {
        $env:SILLAGE_INSTALLED_VERSION = $Version
        $target = Join-Path $work 'target'
        . "$PSScriptRoot\..\tools\ReleasePaths.ps1"
        Invoke-RustChromeReleaseBuild -CargoArguments @('--manifest-path',(Join-Path $PSScriptRoot 'update\Cargo.toml'),'--target-dir',$target)
    } finally { $env:SILLAGE_INSTALLED_VERSION = $previousVersion }
    $updater = Get-Item -LiteralPath (Join-Path $target 'release\RustChromeUpdate.exe')
    & node.exe "$PSScriptRoot\..\tools\check-release-paths.cjs" $updater.FullName
    if ($LASTEXITCODE) { throw 'Updater failed the release path check.' }
    $install.Add('SetOutPath "$INSTDIR"')
    $install.Add(('File "{0}"' -f $updater.FullName))
    $uninstall.Add('Delete "$INSTDIR\RustChromeUpdate.exe"')
    $bytes += $updater.Length
}
$directories.Reverse()
foreach ($directory in $directories) {
    $uninstall.Add(('RMDir "$INSTDIR\{0}"' -f $directory))
}
$utf8 = [System.Text.UTF8Encoding]::new($true)
[IO.File]::WriteAllLines((Join-Path $work 'install-files.nsh'), $install.ToArray(), $utf8)
[IO.File]::WriteAllLines((Join-Path $work 'uninstall-files.nsh'), $uninstall.ToArray(), $utf8)

# SHA-256 from the NSIS project file list on SourceForge, release 3.13.
$sha = 'ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8'
$archive = Join-Path $work 'nsis-3.13.zip'
if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
    foreach ($mirror in 'downloads','phoenixnap.dl','netix.dl','master.dl','pilotfiber.dl') {
        $url = "https://$mirror.sourceforge.net/project/nsis/NSIS%203/3.13/nsis-3.13.zip"
        & curl.exe --proto '=https' --proto-redir '=https' -fsSL --max-time 40 -o $archive $url
        if (!$LASTEXITCODE -and (Get-FileHash -LiteralPath $archive).Hash -eq $sha) { break }
    }
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) {
    throw "Invalid NSIS archive hash. Check $archive."
}
& tar.exe -xf $archive -C $work
if ($LASTEXITCODE -ne 0) { throw 'Could not extract NSIS.' }
$compiler = Join-Path $work 'nsis-3.13\makensis.exe'
$sizeKiB = [Math]::Ceiling($bytes / 1KB)
$options = @('/V2','/WX','/NOCONFIG','/INPUTCHARSET','UTF8',"/DVERSION=$Version","/DOUTPUT=$artifact","/DKIB=$sizeKiB")
$icon = Join-Path $source 'extension\RustChrome.ico'
$options += "/DAPP_ICON=$icon"
if ($env:SILLAGE_UPDATE_URL) { $options += '/DUPDATE_ENABLED' }
if ($Fast) { $options += '/DFAST' }
& $compiler @options (Join-Path $PSScriptRoot 'RustChrome.nsi')
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $artifact -PathType Leaf)) {
    throw 'Installer build failed.'
}
$hash = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(($artifact+'.sha256'), ($hash+'  '+[IO.Path]::GetFileName($artifact)+[Environment]::NewLine), [Text.Encoding]::ASCII)
[pscustomobject]@{Installer=$artifact; Size=(Get-Item -LiteralPath $artifact).Length; SHA256=$hash}
