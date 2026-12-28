# Local one-shot upgrade. No scheduled task or startup entry, no process termination.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)]
    [ValidatePattern('^[0-9a-fA-F]{64}$')]
    [string] $ExpectedSha256,
    [ValidateRange(1,720)]
    [int] $WaitMinutes=720,
    [switch] $InspectOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$dist=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\dist')).Path
$version='0.4.6'
$setup=Join-Path $dist "RustChrome-Setup-$version-x64.exe"
$log=Join-Path $dist "Installation-$version.txt"
$install=Join-Path $env:LOCALAPPDATA 'Programs\Sillage'
$launcher=Join-Path $install 'Sillage.exe'
$engine=Join-Path $install 'engine\Chrome-bin\chrome.exe'
$updater=Join-Path $install 'SillageUpdate.exe'
$proxy=Join-Path $install 'engine\Chrome-bin\chrome_proxy.exe'
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Sillage'
function Write-InstallState([string] $Info) {
    $message=(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')+'  '+$Info
    if (!$InspectOnly) {Add-Content -LiteralPath $log -Value $message -Encoding UTF8}
    Write-Output $message
}
function Test-ExistingInstallation {
    if (!(Test-Path -LiteralPath $key)) {return $false}
    $installed=Get-ItemProperty -LiteralPath $key
    if ($installed.InstallLocation -ne $install -or $installed.DisplayVersion -notin @('0.4.3','0.4.4','0.4.5')) {return $false}
    return (Test-Path -LiteralPath $launcher -PathType Leaf) -and
        (Get-Item -LiteralPath $launcher).VersionInfo.ProductVersion -eq $installed.DisplayVersion
}
function Test-SessionInUse {
    # Ask Windows whether it would allow opening the executable for writing.
    # No bytes are written. Setup also checks the executable locks independently.
    foreach($path in @($engine,$launcher,$updater,$proxy)){
        if (!(Test-Path -LiteralPath $path -PathType Leaf)){
            if ($path -eq $updater -or $path -eq $proxy){continue}
            throw 'Programme introuvable'
        }
        try {
            $handle=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
            $handle.Dispose()
        } catch {return $true}
    }
    return $false
}
function Test-VerifiedSetup {
    $file=Get-Item -LiteralPath $setup
    return !($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
        $file.VersionInfo.ProductName -eq 'RustChrome' -and
        $file.VersionInfo.ProductVersion -eq $version -and
        (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -eq $ExpectedSha256
}
try {
    if (!(Test-VerifiedSetup)) {throw 'Empreinte du programme invalide.'}
    if (!(Test-ExistingInstallation)) {Write-InstallState 'Version source absente ou deja remplacee. Aucune modification.';exit 0}
    $busy=Test-SessionInUse
    if ($InspectOnly) {Write-InstallState "RustChrome $version, paquet valide, session active = $busy";exit 0}
    $limit=(Get-Date).AddMinutes($WaitMinutes)
    if ($busy) {Write-InstallState "Installation en attente de la fermeture normale du navigateur, limite $($limit.ToString('yyyy-MM-dd HH:mm:ss'))."}
    while($busy){
        if ((Get-Date) -ge $limit){Write-InstallState 'Attente terminee. Installation manuelle disponible.';exit 32}
        Start-Sleep -Seconds 4
        if (!(Test-ExistingInstallation)) {Write-InstallState 'Installation deja modifiee. Fin de attente.';exit 0}
        $busy=Test-SessionInUse
    }
    if (!(Test-VerifiedSetup) -or !(Test-ExistingInstallation) -or (Test-SessionInUse)) {throw 'Installation modifiee ou occupee.'}
    $worker=Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
    if ($worker.ExitCode -ne 0) {throw "Installation interrompue, code $($worker.ExitCode)."}
    $current=Get-ItemProperty -LiteralPath $key
    if ($current.DisplayVersion -ne $version -or $current.DisplayName -ne 'RustChrome' -or
        $current.InstallLocation -ne $install) {throw 'Version cible absente.'}
    foreach ($old in @($launcher,$engine,$updater,(Join-Path $install 'extension\licenses\chromium.txt'))) {
        if (Test-Path -LiteralPath $old) {throw 'Ancien fichier encore present.'}
    }
    $source=Join-Path $dist 'RustChrome'
    $files=@(Get-ChildItem -LiteralPath $source -Force -File -Recurse)
    foreach($file in $files){
        $relative=$file.FullName.Substring($source.Length+1)
        if ($relative -like 'engine\Chrome-bin\Dictionaries\*.bdic'){continue}
        $target=Join-Path $install $relative
        if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash){throw "Ecart de fichier $relative"}
    }
    Write-InstallState "RustChrome $version installe et fichiers verifies."
} catch {
    Write-InstallState ('Interruption - '+$_.Exception.Message)
    exit 1
}
