#requires -Version 7.4
# Appeler une fois par job GitHub hébergé windows-2025, sans jeton dans le step.
# Installation neuve, mise à niveau standard et mise à niveau sous Programs\Sillage.
# Les deux fichiers sont déjà téléchargés. Aucun client ni désinstalleur n'est lancé.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('sillage')][string]$App,
    [Parameter(Mandatory)][ValidateSet('fresh','upgrade','legacy')][string]$Mode,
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
    Old='1.0.5'; Baseline='ab387c1ed52750f9e445ace57bde61e066218eb42d3655db9b81eeaf06519a5a'
    OldExe='b51068c0f8f5759df52385e94784fae5c3dd5c8b11a0243dc97be2a8e542c59b'
    OldEngine='cc2aacad787915236ddf0ee409cd5579b33790008244d926597948d5d54d673b'
    OldFjord='e3349d6e32ba938a08396407384a00263cc7baf98b9a6657bf523163e11836e3'
    OldToolbar='71bacdb8e29f81f0006756c76965193211251a5af71ece51cc449cef1a4943ba'
    OldFjordToolbar='2dca6151636a606c7678434be0ab150469ca01a63b7def4b7f2905190f25e9e1'
    OldTheme='f3113d85d16208da0288f4230d7f792f74b0cdadbe1b73283b090136a7b53b28'
    Setup='f6f17a61a6022cfefeef80a2e05ae2f93ac37245bceffc137f8144eac9ab1787'
    Exe='aa61df7f87f621b17356fa6368275e23500562495a5d339d140944db3fee56ba'
    Toolbar='71bacdb8e29f81f0006756c76965193211251a5af71ece51cc449cef1a4943ba'
    FjordToolbar='2dca6151636a606c7678434be0ab150469ca01a63b7def4b7f2905190f25e9e1'
    Theme='221a6f63c6909563bb952bf6ba849160497544d5dd90df18881af9dabd865254'
}
$upgrade = $Mode -cin 'upgrade','legacy'
$msi = $case.ContainsKey('Upgrade')
foreach ($key in 'Setup','Exe','Toolbar','FjordToolbar','Theme','Baseline','OldExe','OldEngine',
                 'OldFjord','OldToolbar','OldFjordToolbar','OldTheme') {
    if ($case[$key] -cnotmatch '^[0-9a-f]{64}\z') { throw "Empreinte invalide pour $key." }
}
if ($Version -cne '1.0.6' -or $Sha256 -cne $case.Setup -or
    $env:REVISION -cnotmatch '^[0-9a-f]{40}\z' -or
    $Package -cne (Join-Path $env:RUNNER_TEMP 'RustChrome-Setup-1.0.6-x64.exe')) {
    throw 'Version ou empreinte hors du périmètre validé.'
}
if ($upgrade) {
    if ($PreviousPackage -cne (Join-Path $env:RUNNER_TEMP 'RustChrome-Setup-1.0.5-x64.exe') -or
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
$standardDir = Join-Path $local "Programs\$($case.Name)"
$legacyDir = Join-Path $local 'Programs\Sillage'
$directory = if ($Mode -ceq 'legacy') { $legacyDir } else { $standardDir }
$otherDir = if ($Mode -ceq 'legacy') { $standardDir } else { $legacyDir }
$binary = Join-Path $directory $case.Binary
$dataDir = Join-Path $local $case.Data
$previewDir = Join-Path $local 'RustChromeFjordPreview'
$manifestPath = Join-Path $directory 'extension\manifest.json'
$enginePath = Join-Path $directory 'engine\Chrome-bin\159.0.8154.113\chrome.dll'
$fjordPath = Join-Path $directory 'engine\Fjord\Chrome-bin\159.0.8154.113\chrome.dll'
$uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$registry = Join-Path $uninstall $case.Arp
$linkName = "$($case.Name).lnk"
$links = @(Join-Path ([Environment]::GetFolderPath('Programs')) $linkName)
$empty = @($standardDir, $legacyDir, $dataDir, $previewDir, $registry)
if ($App -eq 'sillage') {
    $links += Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'RustChrome.lnk'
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

function Assert-FjordResources([string]$Theme, [string]$Toolbar, [string]$FjordToolbar) {
    $themePath = Join-Path $directory 'fjord-theme\manifest.json'
    $toolbarPath = Join-Path (Split-Path $enginePath -Parent) 'resources.pak'
    $fjordToolbarPath = Join-Path (Split-Path $fjordPath -Parent) 'resources.pak'
    foreach ($path in $themePath, $toolbarPath, $fjordToolbarPath) { Assert-PlainPath $path }
    $themeDigest = (Get-FileHash -LiteralPath $themePath -Algorithm SHA256).Hash
    $toolbarDigest = (Get-FileHash -LiteralPath $toolbarPath -Algorithm SHA256).Hash
    $fjordToolbarDigest = (Get-FileHash -LiteralPath $fjordToolbarPath -Algorithm SHA256).Hash
    if ($themeDigest -ne $Theme -or $toolbarDigest -ne $Toolbar -or $fjordToolbarDigest -ne $FjordToolbar) {
        throw "Empreinte du thème ou de la barre d’outils Hibbiki ou Fjord incorrecte."
    }
    $data = Get-Content -LiteralPath $themePath -Raw -Encoding utf8 | ConvertFrom-Json
    if (!$data.theme -or !$data.name -or !$data.version) { throw 'Thème Fjord incorrect.' }
    Write-Host "Hibbiki resources.pak SHA256 $toolbarDigest / Fjord resources.pak SHA256 $fjordToolbarDigest / thème SHA256 $themeDigest"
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
        if ($Mode -ceq 'legacy') {
            # La clé est absente sur cette machine vierge. Reproduire le chemin
            # d'une ancienne installation pour les deux installateurs successifs.
            $null = New-Item -Path $registry -Force
            $null = New-ItemProperty -LiteralPath $registry -Name InstallLocation -Value $legacyDir -PropertyType String
        }
        $previousKey = Install-CheckedPackage $old $PreviousVersion $case.OldExe
        Assert-PlainPath $manifestPath
        Assert-PlainPath $enginePath
        Assert-PlainPath $fjordPath
        $previousManifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json
        if (!$previousManifest.key -or $previousManifest.version_name -cne $PreviousVersion -or
            (Get-FileHash -LiteralPath $fjordPath).Hash -ne $case.OldFjord -or
            (Get-FileHash -LiteralPath $enginePath).Hash -ne $case.OldEngine) {
            throw 'Moteur ou extension de référence incorrect.'
        }
        Assert-FjordResources $case.OldTheme $case.OldToolbar $case.OldFjordToolbar
        [void][IO.Directory]::CreateDirectory($dataDir)
        Assert-PlainPath $dataDir
        # Témoins inertes de conservation des fichiers. Les essais du moteur
        # avec une vraie base de cookies fictifs sont dans identity-upgrade.cjs.
        $id = [guid]::NewGuid().ToString()
        $profileFiles = @('native.json', 'Navigation\Local State',
                          "Espaces\$id.bin", "Coffre\$id-passwords.dpapi",
                          "sillage-cloud\google-$id.dpapi", "sillage-cloud\microsoft-$id.dpapi")
        foreach ($profileName in 'Default','Profile 1') {
            foreach ($file in 'Preferences','Secure Preferences','Bookmarks','Network\Cookies',
                      'Login Data','Web Data','Sessions\Session_123456789','Local Storage\leveldb\000003.log',
                      'Local Extension Settings\gdgfboeebmbhjbnalhbmfbnalfjmmojl\000003.log') {
                $profileFiles += "Navigation\$profileName\$file"
            }
        }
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
    if ((Test-Path -LiteralPath $otherDir) -or (Test-Path -LiteralPath $previewDir)) {
        throw 'Dossier de programme ou de profil parallèle détecté.'
    }
    # Les deux moteurs sont obligatoires, y compris pour une installation neuve.
    # Le chemin et la DLL Hibbiki de 1.0.5 restent inchangés pour les comptes
    # Chromium. Le second moteur doit bien embarquer une autre DLL.
    $launchers = @()
    foreach ($engine in $enginePath, $fjordPath) {
        Assert-PlainPath $engine
        $launcher = Join-Path (Split-Path (Split-Path $engine -Parent) -Parent) 'RustChrome.exe'
        Assert-PlainPath $launcher
        $engineAcl = (Get-Acl -LiteralPath $launcher).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
        foreach ($sid in 'S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646',
                        'S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798') {
            $rules = @($engineAcl | Where-Object { $_.IdentityReference.Value -ceq $sid -and $_.AccessControlType -eq 'Allow' })
            $rx = [int][Security.AccessControl.FileSystemRights]::ReadAndExecute
            if (!($rules | Where-Object { ([int]$_.FileSystemRights -band $rx) -eq $rx }) -or
                ($rules | Where-Object { [int]$_.FileSystemRights -band [int][Security.AccessControl.FileSystemRights]::Write })) {
                throw "Droits de lecture et d’exécution du bac à sable incorrects."
            }
        }
        $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($launcher)
        if ($info.ProductName -cne $case.Name -or $info.ProductVersion -cne '159.0.8154.113') {
            throw 'Identité du moteur incorrecte.'
        }
        $launchers += (Get-FileHash -LiteralPath $launcher).Hash
    }
    $engineDigest = (Get-FileHash -LiteralPath $enginePath).Hash
    $fjordDigest = (Get-FileHash -LiteralPath $fjordPath).Hash
    if ($engineDigest -ne $case.OldEngine -or $fjordDigest -ne $case.OldFjord -or $launchers[0] -eq $launchers[1]) {
        throw 'Les moteurs Hibbiki et Fjord attendus ne sont pas tous les deux installés.'
    }
    Write-Host "Hibbiki chrome.dll SHA256 $engineDigest / Fjord chrome.dll SHA256 $fjordDigest"
    Assert-FjordResources $case.Theme $case.Toolbar $case.FjordToolbar
    Assert-PlainPath $manifestPath
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json
    if ($manifest.name -cne $case.Name -or $manifest.version_name -cne $Version -or
        !$manifest.key -or ($upgrade -and $manifest.key -cne $previousManifest.key) -or
        $manifest.background.service_worker -cne "worker-$Version.0.js" -or
        $manifest.version -cne "$Version.0" -or $manifest.chrome_url_overrides.newtab -cne 'index.html') {
        throw 'Extension installée incorrecte.'
    }
    Assert-PlainPath (Join-Path $directory "extension\$($manifest.background.service_worker)")
    $workerPath = Join-Path $directory 'extension\worker.js'
    Assert-PlainPath $workerPath
    $worker = Get-Content -LiteralPath $workerPath -Raw -Encoding utf8
    if (!$worker.Contains("const nativeHost='fr.sillage.browser'") -or $worker.Contains('fr.rustchrome.fjord')) {
        throw 'Hôte de messagerie stable incorrect.'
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
        Write-Host "Mise à niveau depuis $PreviousVersion, $($markers.Count) témoins conservés sur deux profils."
    }
    Start-Sleep -Seconds 2
    Assert-Closed
    Write-Host "$App $Mode $Version $Sha256 OK (Windows Server $([Environment]::OSVersion.Version))"
} finally {
    if ($subscribed) { Unregister-Event -SourceIdentifier $watch }
    if ($old) { $old.Dispose() }
    $next.Dispose()
}
