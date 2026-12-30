#requires -Version 7.4
# Appeler une fois par job GitHub hébergé windows-2025, sans jeton dans le step.
# Un job neuf et un autre avec la précédente version publique pour chaque produit.
# Les deux fichiers sont déjà téléchargés. Aucun client ni désinstalleur n'est lancé.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('sillage')][string]$App,
    [Parameter(Mandatory)][ValidateSet('fresh','upgrade')][string]$Mode,
    [Parameter(Mandatory)][string]$Package,
    [Parameter(Mandatory)][string]$Sha256,
    [Parameter(Mandatory)][string]$Version,
    [string]$PreviousPackage,
    [string]$PreviousSha256,
    [string]$PreviousVersion
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess -or
    $env:CI -cne 'true' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ARCH -cne 'X64' -or (Get-CimInstance Win32_OperatingSystem).ProductType -ne 3 -or
    [Environment]::OSVersion.Version.Build -ne 26100 -or
    $env:GITHUB_REPOSITORY -cnotmatch '^devnsanchez/RustChrome$' -or
    $env:GITHUB_REF -cne 'refs/heads/main' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
    $env:GITHUB_SHA -cnotmatch '^[0-9a-f]{40}$' -or $env:GITHUB_RUN_ID -notmatch '^[0-9]+$' -or
    !$env:RUNNER_TEMP -or !$env:GITHUB_WORKSPACE -or $env:GH_TOKEN -or $env:GITHUB_TOKEN) {
    throw 'Ce banc exige un job GitHub hébergé windows-2025 sur la branche principale, sans jeton.'
}

# Ne jamais laisser un chemin ou un condensat de workflow choisir à lui seul un EXE.
$case = @{
    Name='RustChrome'; Binary='RustChrome.exe'; Data='Sillage'; Arp='Sillage'
    Old='1.0.0'; Baseline='b3590d1dfbb48c5219079cb500591e8d66e8e8aaae1826922e4d3f0e7641f650'
    OldExe='39062caa34d548c7d3718fb82a89dfac3c8c69756823a948674ae97478bb681f'
    Setup='2d223749d598c9c3be52c706a23120e97e39d3d9ebde5861ad6364031bb4b504'
    Exe='aa8908755440b8e14c99bb3d15ced5bc51725733bfa74bec33177354e92bf4f0'
}
$upgrade = $Mode -eq 'upgrade'
$msi = $case.ContainsKey('Upgrade')
if ($Version -cne '1.0.1' -or $Sha256 -cne $case.Setup -or
    $case.Setup -cnotmatch '^[0-9a-f]{64}\z' -or $case.Exe -cnotmatch '^[0-9a-f]{64}\z' -or
    $env:REVISION -cnotmatch '^[0-9a-f]{40}\z' -or
    $Package -cne (Join-Path $env:RUNNER_TEMP 'RustChrome-Setup-1.0.1-x64.exe')) {
    throw 'Version ou empreinte hors du périmètre validé.'
}
if ($upgrade) {
    if ($PreviousPackage -cne (Join-Path $env:RUNNER_TEMP 'RustChrome-Setup-1.0.0-x64.exe') -or
        $PreviousVersion -cne $case.Old -or $PreviousSha256 -cne $case.Baseline) {
        throw 'Référence publique antérieure incorrecte.'
    }
} elseif ($PreviousPackage -or $PreviousVersion -or $PreviousSha256) {
    throw 'Aucune référence antérieure en installation neuve.'
}

function Assert-PlainPath([string]$Path) {
    $entry = Get-Item -LiteralPath $Path -Force
    while ($entry) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Lien de fichiers interdit.' }
        $entry = if ($entry -is [IO.DirectoryInfo]) { $entry.Parent } else { $entry.Directory }
    }
}

function Open-PinnedPackage([string]$Path, [string]$Digest) {
    $extension = if ($msi) { '.msi' } else { '.exe' }
    if ($Path -notmatch '^[a-z]:\\[^:]+$' -or [IO.Path]::GetExtension($Path) -ne $extension) {
        throw 'Fichier local absolu requis.'
    }
    $resolved = (Get-Item -LiteralPath $Path -Force).FullName
    $roots = @($env:RUNNER_TEMP, $env:GITHUB_WORKSPACE)
    if (!($roots | Where-Object { $resolved.StartsWith([IO.Path]::GetFullPath($_).TrimEnd('\') + '\', 'OrdinalIgnoreCase') })) {
        throw 'Paquet hors des répertoires du job.'
    }
    Assert-PlainPath $resolved
    $stream = [IO.File]::Open($resolved, 'Open', 'Read', 'Read')
    try {
        if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $Digest) { throw 'Empreinte du paquet incorrecte.' }
        return $stream
    } catch { $stream.Dispose(); throw }
}

$local = [Environment]::GetFolderPath('LocalApplicationData')
if (!$local -or $local -ne $env:LOCALAPPDATA) { throw 'Environnement de test incorrect.' }
$directory = Join-Path $local "Programs\$($case.Name)"
$binary = Join-Path $directory $case.Binary
$dataDir = Join-Path $local $case.Data
$uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$registry = Join-Path $uninstall $case.Arp
$linkName = "$($case.Name).lnk"
$links = @(Join-Path ([Environment]::GetFolderPath('Programs')) $linkName)
$empty = @($directory, $dataDir, $registry)
if ($App -eq 'sillage') {
    $links += Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'RustChrome.lnk'
    $empty += Join-Path $local 'Programs\Sillage'
}
foreach ($path in ($empty + $links)) {
    if (Test-Path -LiteralPath $path) { throw 'État initial non vierge.' }
}

function Assert-Shortcut([string]$Path, [string]$MsiIconHash) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { throw 'Raccourci absent.' }
    Assert-PlainPath $Path
    # Lecture seule du lien existant. Ne pas appeler Save ni ouvrir sa cible.
    $shell = New-Object -ComObject WScript.Shell
    $link = $null
    try {
        $link = $shell.CreateShortcut($Path)
        if ($link.TargetPath -ne $binary -or $link.Arguments) { throw 'Cible du raccourci incorrecte.' }
        $icon = [Environment]::ExpandEnvironmentVariables([string]$link.IconLocation)
        if ($icon -match ',\s*(-?\d+)$' -and [int]$Matches[1] -ne 0) { throw 'Index incorrect.' }
        $icon = ($icon -replace ',\s*0$','').Trim('"')
        if ($MsiIconHash) {
            if (!$icon -or (Get-FileHash -LiteralPath $icon).Hash -ne $MsiIconHash) {
                throw 'Icône du raccourci différente de celle du MSI.'
            }
        } elseif ($icon -and $icon -ne $binary) { throw 'Icône NSIS étrangère à la cible.' }
    } finally {
        if ($link) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($link) }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
    }
}

function Assert-Closed {
    if ((Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($case.Binary)) -ErrorAction SilentlyContinue) -or
        (Get-Event -SourceIdentifier $watch -ErrorAction SilentlyContinue)) {
        throw 'Démarrage du client détecté.'
    }
}

function Install-CheckedPackage([IO.FileStream]$Stream, [string]$ExpectedVersion, [string]$ExpectedDigest) {
    Assert-Closed
    $file = $Stream.Name
    $iconDigest = ''
    $metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($file)
    if ($metadata.ProductName -cne $case.Name -or $metadata.ProductVersion -cne $ExpectedVersion) {
        throw 'Identité NSIS incorrecte.'
    }
    $arp = $registry
    # /S est sensible à la casse. Aucune action Exec dans les sections
    # d'installation. RustChrome propose de s'ouvrir sur la seule page finale,
    # ignorée en mode silencieux. Les MessageBox du parcours ont /SD.
    $tool = $file
    $arguments = @('/S')
    $setup = Start-Process -FilePath $tool -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($setup.ExitCode -ne 0) { throw "Échec de l’installation, code $($setup.ExitCode)." }
    Assert-Closed
    $entry = Get-ItemProperty -LiteralPath $arp
    if ($entry.DisplayName -cne $case.Name -or $entry.DisplayVersion -cne $ExpectedVersion) {
        throw 'Version ou nom incorrect dans les programmes installés.'
    }
    if ($entry.InstallLocation -ne $directory -or
        ($entry.DisplayIcon -replace ',0$','').Trim('"') -ne $binary) { throw 'Registre NSIS incohérent.' }
    Assert-PlainPath $binary
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($binary)
    $hash = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
    if ($info.ProductName -cne $case.Name -or $info.ProductVersion -cne $ExpectedVersion -or
        $ExpectedDigest -ne $hash) { throw 'Version ou empreinte installée incorrecte.' }
    foreach ($path in $links) { Assert-Shortcut $path $iconDigest }
    Write-Host "$App $ExpectedVersion EXE SHA256 $hash / $($links.Count) raccourci(s) conforme(s)"
    return $arp
}

$watch = 'qualification-' + [guid]::NewGuid().ToString('N')
$next = Open-PinnedPackage $Package $case.Setup
$old = $null
$subscribed = $false
try {
    if ($upgrade) { $old = Open-PinnedPackage $PreviousPackage $case.Baseline }
    # Observation passive des démarrages, y compris d'un processus déjà terminé.
    $null = Register-CimIndicationEvent -SourceIdentifier $watch -Query "SELECT * FROM Win32_ProcessStartTrace WHERE ProcessName='$($case.Binary)'"
    $subscribed = $true
    if ($upgrade) {
        $previousKey = Install-CheckedPackage $old $PreviousVersion $case.OldExe
        [void][IO.Directory]::CreateDirectory($dataDir)
        Assert-PlainPath $dataDir
        $profileFiles = @('profil-fictif.json', 'Navigation\Default\Preferences',
                          'Navigation\Default\Bookmarks')
        $markers = @{}
        foreach ($name in $profileFiles) {
            $marker = Join-Path $dataDir $name
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $marker))
            Assert-PlainPath (Split-Path -Parent $marker)
            if (Test-Path -LiteralPath $marker) {
                throw 'Profil déjà présent.'
            }
            $sample = @{ qualification = [guid]::NewGuid().ToString('N') } | ConvertTo-Json -Compress
            [IO.File]::WriteAllText($marker, $sample)
            $markers[$marker] = (Get-FileHash -LiteralPath $marker).Hash
        }
    }
    $currentKey = Install-CheckedPackage $next $Version $case.Exe
    $manifestPath = Join-Path $directory 'extension\manifest.json'
    Assert-PlainPath $manifestPath
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json
    if ($manifest.name -cne $case.Name -or $manifest.version_name -cne $Version -or
        $manifest.version -cne "$Version.0" -or $manifest.chrome_url_overrides.newtab -cne 'index.html') {
        throw 'Extension installée incorrecte.'
    }
    foreach ($size in 16,32,48,128) {
        $icon = "compass-$size.png"
        if ($manifest.icons."$size" -cne $icon -or $manifest.action.default_icon."$size" -cne $icon) {
            throw 'Référence incorrecte à la boussole RustChrome.'
        }
        $path = Join-Path $directory "extension\$icon"
        Assert-PlainPath $path
        $source = git rev-parse --verify "${env:REVISION}:extension/$icon"
        if ($LASTEXITCODE -or $source -cnotmatch '^[0-9a-f]{40}\z') { throw 'Icône source absente.' }
        $installed = git hash-object --no-filters -- $path
        if ($LASTEXITCODE -or $installed -cne $source) { throw 'Icône installée différente des sources.' }
    }
    if ($upgrade) {
        foreach ($marker in $markers.Keys) {
            Assert-PlainPath $marker
            if ((Get-FileHash -LiteralPath $marker).Hash -ne $markers[$marker]) { throw 'Profil fictif altéré.' }
        }
        Write-Host "Mise à niveau depuis $PreviousVersion, témoins du profil conservés."
    }
    Start-Sleep -Seconds 2
    Assert-Closed
    Write-Host "$App $Mode $Version $Sha256 OK (Windows Server $([Environment]::OSVersion.Version))"
} finally {
    if ($subscribed) { Unregister-Event -SourceIdentifier $watch }
    if ($old) { $old.Dispose() }
    $next.Dispose()
}
