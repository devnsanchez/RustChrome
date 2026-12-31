[CmdletBinding()]
param([switch]$Setup,[switch]$Gnu)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location $PSScriptRoot
try {
    if ($Gnu) { . .\tools\Gnu.ps1 }
    $targetDir=if ($env:CARGO_TARGET_DIR) {$env:CARGO_TARGET_DIR} else {'target'}
    $pin=Get-Content -LiteralPath 'engine-release.json' -Raw | ConvertFrom-Json
    $expected=$pin.sha256
    if ($pin.tag -notmatch '^v(\d+\.\d+\.\d+\.\d+)-r\d+$') {throw 'Bad engine version.'}
    $engineVersion=$Matches[1]
    $source="https://github.com/Hibbiki/chromium-win64/releases/download/$($pin.tag)/chrome.7z"
    $null=New-Item -ItemType Directory -Force -Path .cache,dist
    $archive=Join-Path $PSScriptRoot '.cache\chrome.7z'
    if (!(Test-Path -LiteralPath $archive)) {
        & curl.exe -fLsS --retry 2 -o $archive $source
        if ($LASTEXITCODE) {throw 'Engine download failed.'}
    }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $expected) {throw 'Invalid engine SHA-256.'}
    $fjord = Get-Content -LiteralPath 'engine-fjord.json' -Raw | ConvertFrom-Json
    if ($fjord.version -cne $engineVersion -or $fjord.revision -cne 'd5259508ce2741a8a95a777bc5322901f84ffbf2' -or
        $fjord.sha256 -cnotmatch '^[0-9a-f]{64}\z') { throw 'Invalid Fjord pin.' }
    $tag = "fjord-$engineVersion-" + $fjord.sha256.Substring(0,12)
    $native = Join-Path $PSScriptRoot ".cache\$tag.7z"
    if (!(Test-Path -LiteralPath $native)) {
        $asset = "https://github.com/devnsanchez/RustChrome/releases/download/$tag/fjord.7z"
        $part = "$native.$([guid]::NewGuid().ToString('N')).part"
        & curl.exe --proto '=https' --proto-redir '=https' -fLsS --retry 2 -o $part $asset
        if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $part).Hash -ne $fjord.sha256) {throw 'Fjord download failed.'}
        Move-Item -LiteralPath $part -Destination $native
    }
    if ((Get-FileHash -LiteralPath $native).Hash -ne $fjord.sha256) {throw 'Invalid Fjord SHA-256.'}
    . .\tools\ReleasePaths.ps1
    Invoke-RustChromeReleaseBuild
    & node.exe .\tools\check-release-paths.cjs "$targetDir\release\rustchrome.exe"
    if ($LASTEXITCODE) {throw 'Launcher failed the release path check.'}
    $temp=Join-Path $PSScriptRoot ('.cache\bundle-'+[guid]::NewGuid().ToString('N'))
    $null=New-Item -ItemType Directory -Path "$temp\engine" -Force
    Copy-Item -LiteralPath "$targetDir\release\rustchrome.exe" -Destination "$temp\RustChrome.exe"
    Copy-Item -LiteralPath extension -Destination "$temp\extension" -Recurse
    $null=New-Item -ItemType Directory -Path "$temp\fjord-theme"
    Copy-Item -LiteralPath fjord-theme/manifest.json -Destination "$temp\fjord-theme"
    # One stable launcher, extension and host. Never run the preview's
    # host rewrite against a stable package. Keep the 1.0.1 path for accounts.
    foreach ($engine in @($native, $archive)) {
        & tar.exe -xf $engine -C "$temp\engine"
        if ($LASTEXITCODE -or !(Test-Path -LiteralPath "$temp\engine\Chrome-bin\$engineVersion\chrome.dll")) {throw 'Engine extraction failed.'}
        & .\tools\Set-EngineIcon.ps1 -Bundle $temp
        $mode = if ($engine -eq $native) { '--fjord' } else { '--compat' }
        & node.exe .\tools\engine-logos.cjs $temp $mode
        if ($LASTEXITCODE) {throw 'Engine logo verification failed.'}
        & .\tools\Set-EngineIcon.ps1 -Bundle $temp -VerifyOnly
        if ($engine -eq $native) {
            $null=New-Item -ItemType Directory -Path "$temp\engine\Fjord"
            Move-Item -LiteralPath "$temp\engine\Chrome-bin" -Destination "$temp\engine\Fjord\Chrome-bin"
        }
    }
    Copy-Item -LiteralPath transfer -Destination "$temp\Transfert-Chrome" -Recurse
    Copy-Item -LiteralPath LIRE-MOI.txt -Destination $temp
    Copy-Item -LiteralPath LICENSE -Destination "$temp\LICENCE-APPLICATION.txt"
    & node.exe .\tools\notices.cjs "$temp\Licences-Rust.txt"
    if ($LASTEXITCODE) {throw 'Failed to generate notices.'}
    $dest=Join-Path $PSScriptRoot 'dist\RustChrome'
    if (Test-Path -LiteralPath $dest) {
        $current=Get-Item -LiteralPath $dest
        if ($current.FullName -ne $dest -or ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !(Test-Path -LiteralPath "$dest\RustChrome.exe")) {throw 'Refusing to move an unknown folder.'}
        $backup=Join-Path $PSScriptRoot ('.cache\previous-'+[guid]::NewGuid().ToString('N'))
        if (!([IO.Path]::GetFullPath($backup).StartsWith("$PSScriptRoot\.cache\"))) {throw 'Invalid backup path.'}
        Move-Item -LiteralPath $current.FullName -Destination $backup
    }
    if (!([IO.Path]::GetFullPath($temp).StartsWith("$PSScriptRoot\.cache\bundle-")) -or [IO.Path]::GetFullPath($dest) -ne "$PSScriptRoot\dist\RustChrome") {throw 'Invalid bundle path.'}
    Move-Item -LiteralPath $temp -Destination $dest
    Write-Output "Application: $dest\RustChrome.exe"
    if ($Setup) {
        & .\packaging\Build-Setup.ps1 -Fast
        & .\packaging\Verify-Setup.ps1 -WithUpdater:([bool]$env:SILLAGE_UPDATE_URL)
    }
} finally {Pop-Location}
