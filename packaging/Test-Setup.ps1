# Compile a minimal fixture and inspect the output without running Setup.
param([string] $Launcher)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$build = Join-Path $PSScriptRoot 'Build-Setup.ps1'
$root = Join-Path $PSScriptRoot '.cache\test packaging RustChrome 1.0.5'
$source = Join-Path $root 'Bundle'
$null = New-Item -ItemType Directory -Force -Path "$source\engine\Chrome-bin", "$source\extension\licenses", "$source\Transfert-Chrome"
$binary = @('..\dist\RustChrome\RustChrome.exe','..\.cache\gnu\release\rustchrome.exe','..\target\release\rustchrome.exe') |
    ForEach-Object {Join-Path $PSScriptRoot $_} |
    Where-Object {(Test-Path -LiteralPath $_) -and (Get-Item -LiteralPath $_).VersionInfo.ProductVersion -eq '1.0.5'} |
    Select-Object -First 1
if ($Launcher) { $binary = (Resolve-Path -LiteralPath $Launcher).Path }
if (!$binary) {throw 'Build RustChrome 1.0.5 first.'}
Copy-Item -LiteralPath $binary -Destination "$source\RustChrome.exe" -Force
$null = New-Item -ItemType Directory -Force -Path "$source\fjord-theme"
Copy-Item -LiteralPath "$PSScriptRoot\..\fjord-theme\manifest.json" -Destination "$source\fjord-theme" -Force
Copy-Item -LiteralPath $binary -Destination "$source\engine\Chrome-bin\RustChrome.exe" -Force
$null = New-Item -ItemType Directory -Force -Path "$source\engine\Fjord\Chrome-bin"
Copy-Item -LiteralPath $binary -Destination "$source\engine\Fjord\Chrome-bin\RustChrome.exe" -Force
Set-Content -LiteralPath "$source\extension\worker.js" -Value "const nativeHost='fr.rustchrome.fjord'" -Encoding ASCII
Set-Content -LiteralPath "$source\extension\licenses\engine.txt" -Value 'fixture' -Encoding ASCII
Set-Content -LiteralPath "$source\extension\manifest.json" -Value '{"manifest_version":3,"name":"RustChrome","version_name":"1.0.5"}' -Encoding ASCII
Set-Content -LiteralPath "$source\extension\google.js" -Value '// fixture' -Encoding ASCII
Set-Content -LiteralPath "$source\Transfert-Chrome\manifest.json" -Value '{"manifest_version":3}' -Encoding ASCII
Set-Content -LiteralPath "$source\extension\new tab.html" -Value 'test' -Encoding ASCII
$icon = Join-Path $PSScriptRoot '..\extension\RustChrome.ico'
Copy-Item -LiteralPath $icon -Destination "$source\extension\RustChrome.ico" -Force
$license = Join-Path $source 'LICENCE-APPLICATION.txt'
$original = Join-Path $PSScriptRoot '..\LICENSE'
Set-Content -LiteralPath $license -Value 'test' -Encoding ASCII
$rejected = $false
try { & $build -SourceDir $source -OutputDir $root -Fast | Out-Null }
catch {
    if ($_.Exception.Message -ne 'Application license mismatch.') { throw }
    $rejected = $true
}
if (!$rejected) { throw 'Altered license accepted.' }
Copy-Item -LiteralPath $original -Destination $license -Force
$rejected = $false
try { & $build -SourceDir $source -OutputDir $root -Fast | Out-Null }
catch {
    if ($_.Exception.Message -ne 'Stable native host required.') { throw }
    $rejected = $true
}
if (!$rejected) { throw 'Preview native host accepted.' }
Set-Content -LiteralPath "$source\extension\worker.js" -Value "const nativeHost='fr.sillage.browser'" -Encoding ASCII
$result = & $build -SourceDir $source -OutputDir $root -Fast
if ($result.SHA256 -ne (Get-FileHash -LiteralPath $result.Installer).Hash) { throw 'Incorrect hash' }
$metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($result.Installer)
if ($metadata.ProductName -ne 'RustChrome' -or $metadata.ProductVersion -ne '1.0.5') { throw 'Bad assembly identity' }
$cleanup = Get-Content -LiteralPath (Join-Path $PSScriptRoot '.cache\uninstall-files.nsh') -Raw
if (-not $cleanup.Contains('Delete "$INSTDIR\LICENCE-APPLICATION.txt"')) { throw 'License cleanup missing.' }
if (-not $cleanup.Contains('Delete "$INSTDIR\extension\new tab.html"') -or $cleanup -match '[*?]|RMDir /r') {
    throw 'Unsafe or incomplete uninstallation list'
}
$script = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'RustChrome.nsi') -Raw -Encoding UTF8
if ($script -match 'UserChoice|HKLM|RMDir /r' -or $script -notmatch 'RequestExecutionLevel user') {
    throw 'Unexpected per-machine or destructive operation.'
}
foreach ($candidate in @('"http"','"https"','".htm"','".html"','Software\RegisteredApplications',
        'CHECK_CLOSED "Sillage.exe"', 'CHECK_CLOSED "engine\Chrome-bin\chrome.exe"',
        'CHECK_CLOSED "RustChrome.exe"', 'CHECK_CLOSED "engine\Chrome-bin\RustChrome.exe"',
        'CHECK_CLOSED "engine\Fjord\Chrome-bin\RustChrome.exe"', 'CHECK_CLOSED "engine\Fjord\Chrome-bin\chrome_proxy.exe"',
        'Delete "$INSTDIR\Sillage.exe"', 'Delete "$INSTDIR\engine\Chrome-bin\chrome.exe"',
        'Delete "$INSTDIR\SillageUpdate.exe"', 'Delete "$INSTDIR\extension\licenses\chromium.txt"',
        'Delete "$INSTDIR\extension\sillage.ico"',
        'CreateShortcut "$SMPROGRAMS\RustChrome.lnk" "$INSTDIR\RustChrome.exe"',
        'CreateShortcut "$DESKTOP\RustChrome.lnk" "$INSTDIR\RustChrome.exe"')) {
    if (-not $script.Contains($candidate)) { throw "Missing $candidate" }
}
foreach ($invalid in @('01.2.3', '1.2.65536')) {
    $rejected = $false
    try { & $build -SourceDir $source -OutputDir $root -Version $invalid -Fast | Out-Null }
    catch {
        if ($_.FullyQualifiedErrorId -notlike '*ParameterArgumentValidationError*' -and
            $_.Exception.Message -notlike 'Each version field*') { throw }
        $rejected = $true
    }
    if (-not $rejected) { throw "Invalid version accepted: $invalid" }
}
foreach($forbidden in 'native.json','sillage-google.dpapi','sillage-cloud.json','client_secret_qa.json','chrome.exe','Sillage.exe','SillageUpdate.exe','RustChromeUpdate.exe','extension\sillage.ico','extension\licenses\chromium.txt','extension\Profile.rustspaces','extension\Device.rsbackup','extension\Sauvegarde-privee.zip','extension\backup-previous.tar','unexpected.txt'){
$bad = Join-Path $source $forbidden
if (Test-Path -LiteralPath $bad) { throw 'Unexpected file in test directory.' }
try {
    Set-Content -LiteralPath $bad -Value '{}' -Encoding ASCII
    $failed = $false
    try { & $build -SourceDir $source -OutputDir $root -Fast | Out-Null }
    catch {
        if ($_.Exception.Message -notlike 'Refusing to package this entry:*') { throw }
        $failed = $true
    }
    if (-not $failed) { throw "The build accepted an unexpected file: $forbidden" }
} finally {
    if (Test-Path -LiteralPath $bad) { Remove-Item -LiteralPath $bad }
}
}
Write-Output 'OK - installer compiled, metadata, SHA-256, registry targets, cleanup and bundle guards verified.'
