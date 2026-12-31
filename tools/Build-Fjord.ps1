# Local Chromium build only. This never updates the stable package or launches it.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$OutputName = 'Fjord',
    [ValidateRange(1,12)][int]$Jobs = 4,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = Split-Path -Parent $PSScriptRoot
$src = (Resolve-Path -LiteralPath $Source).ProviderPath
$relative = "out/$OutputName"
$out = Join-Path $src $relative
function Assert-FjordStep([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "Échec de l’étape $Step ($LASTEXITCODE)." }
}

if ($CheckOnly) {
    python -B -X utf8 "$PSScriptRoot/identity/prepare.py" $src
    Assert-FjordStep 'contrôle des sources'
    return
}
if ($src -notmatch '\\RustChromeFjord\\src$') { throw 'Répertoire de compilation indépendant requis.' }
foreach ($dir in @($src, "$src/out", $out)) {
    if ((Test-Path -LiteralPath $dir) -and ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Dossier redirigé à préserver $dir"
    }
}
Push-Location -LiteralPath $src
try {
    python -B -X utf8 "$PSScriptRoot/identity/prepare.py" $src --apply
    Assert-FjordStep 'préparation des sources'
    New-Item -ItemType Directory -Force -Path $out | Out-Null
    $gnArgs = Join-Path $out 'args.gn'
    $expected = Get-Content -LiteralPath "$PSScriptRoot/identity/args.gn" -Raw
    if (Test-Path -LiteralPath $gnArgs) {
        if ((Get-Content -LiteralPath $gnArgs -Raw).Replace("`r",'').Trim() -cne $expected.Replace("`r",'').Trim()) {
            throw 'Arguments GN différents. Le fichier existant a été conservé.'
        }
    } else {
        Copy-Item -LiteralPath "$PSScriptRoot/identity/args.gn" -Destination $gnArgs
    }
    $env:PYTHONUTF8 = '1'
    $env:DEPOT_TOOLS_UPDATE = '0'
    $env:PATH = "$src\third_party\cpython3\host\bin;$env:PATH"
    & "$src/buildtools/win/gn.exe" gen $relative "--threads=$Jobs"
    Assert-FjordStep 'génération GN'
    & "$src/third_party/siso/cipd/siso.exe" ninja --offline "--local_jobs=$Jobs" -C $relative chrome/installer/mini_installer:mini_installer_archive
    Assert-FjordStep 'compilation et création du moteur'
    if (!(Test-Path -LiteralPath "$out/chrome.7z")) { throw 'Archive Chromium absente.' }
} finally { Pop-Location }

Push-Location -LiteralPath $repo
try {
    . "$PSScriptRoot/ReleasePaths.ps1"
    $target = Join-Path $repo 'target/fjord-preview'
    Invoke-RustChromeReleaseBuild -CargoArguments @('--features','fjord-preview','--target-dir',$target)
    & node.exe "$PSScriptRoot/check-release-paths.cjs" "$target/release/rustchrome.exe"
    Assert-FjordStep 'contrôle du lanceur'
    $id = [guid]::NewGuid().ToString('N')
    $bundle = Join-Path $repo ".cache/bundle-$id"
    New-Item -ItemType Directory -Path "$bundle/engine" | Out-Null
    & tar.exe -xf "$out/chrome.7z" -C "$bundle/engine"
    Assert-FjordStep 'extraction'
    Copy-Item -LiteralPath "$target/release/rustchrome.exe" -Destination "$bundle/RustChrome.exe"
    Copy-Item -LiteralPath extension -Destination "$bundle/extension" -Recurse
    Copy-Item -LiteralPath LICENSE -Destination "$bundle/LICENCE-APPLICATION.txt"
    & node.exe "$PSScriptRoot/notices.cjs" "$bundle/Licences-Rust.txt"
    Assert-FjordStep 'licences'
    & "$PSScriptRoot/Set-EngineIcon.ps1" -Bundle $bundle
    & node.exe "$PSScriptRoot/identity/stage.cjs" $bundle $out
    Assert-FjordStep 'identité et isolation du profil'
    & "$PSScriptRoot/Set-EngineIcon.ps1" -Bundle $bundle -VerifyOnly
    $dist = Join-Path $repo 'dist'
    New-Item -ItemType Directory -Force -Path $dist | Out-Null
    $dest = Join-Path $dist ("RustChrome-Fjord-" + $id.Substring(0,8))
    if ((Test-Path -LiteralPath $dest) -or
        ((Get-Item -LiteralPath $dist).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ((Get-Item -LiteralPath "$repo/.cache").Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ((Get-Item -LiteralPath $bundle).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        [IO.Path]::GetFullPath($bundle) -ne "$repo\.cache\bundle-$id") { throw 'Chemin de sortie inattendu.' }
    Move-Item -LiteralPath $bundle -Destination $dest
    Write-Output "Aperçu local non installé $dest"
} finally { Pop-Location }
