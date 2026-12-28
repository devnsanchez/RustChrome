# Windows, session interactive. Actions d'accessibilite limitees aux controles
# du PID lance ci-dessous. Aucune saisie globale.
[CmdletBinding()]
param([Parameter(Position=0)][string]$Executable)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName UIAutomationClientsideProviders
$null = [Windows.Automation.AutomationElement]::RootElement
[Windows.Automation.ClientSettings]::RegisterClientSideProviders(
    [UIAutomationClientsideProviders.UIAutomationClientSideProviders]::ClientSideProviderDescriptionTable)
# Sur certaines versions, UIAutomation expose le bouton Ouvrir comme Pane.
# Son fournisseur MSAA garde l'action par defaut du meme bouton Win32.
if (!('SillageImportButton' -as [type])) {
    Add-Type -AssemblyName Accessibility
    # L'assembly Accessibility est aussi distribue pour .NET Framework 4.
    $compilerOptions = @{}
    if ($PSVersionTable.PSEdition -eq 'Core') { $compilerOptions.CompilerOptions = '/nowarn:1701' }
    Add-Type @compilerOptions -ReferencedAssemblies ([Accessibility.IAccessible].Assembly.Location) -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SillageImportButton {
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr handle);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr dialog, IntPtr button);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(
        IntPtr handle, uint id, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible obj);
    public static void Open(IntPtr dialog, IntPtr button, uint pid) {
        uint top, child;
        GetWindowThreadProcessId(dialog, out top);
        GetWindowThreadProcessId(button, out child);
        if (top != pid || child != pid || GetDlgCtrlID(button) != 1 || !IsChild(dialog, button))
            throw new InvalidOperationException("Bouton hors du selecteur de test.");
        var iid = typeof(Accessibility.IAccessible).GUID;
        Accessibility.IAccessible control;
        Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(button,0xfffffffc,ref iid,out control));
        try { control.accDoDefaultAction(0); }
        finally { Marshal.ReleaseComObject(control); }
    }
}
'@
}
$base = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
if (!$Executable) { $Executable = Join-Path $base '.cache\gnu\release\rustchrome.exe' }
$source = Get-Item -LiteralPath $Executable
if ($source.Name -ine 'rustchrome.exe' -or $source.PSIsContainer) { throw 'Binaire RustChrome attendu.' }
$cache = [IO.Directory]::CreateDirectory((Join-Path $base '.cache'))
if ($cache.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Cache redirige.' }
$testId = [guid]::NewGuid().ToString('N')
$profileId = [guid]::NewGuid().ToString()
$fixture = Join-Path $cache.FullName "import-picker-$testId"
$copy = Join-Path $fixture 'RustChrome.exe'
$vault = Join-Path $fixture 'LOCALAPPDATA\Sillage\Coffre'
$targets = @{
    passwordImport = Join-Path $fixture 'fixture.csv'
    chromeBookmarks = Join-Path $fixture 'LOCALAPPDATA\Google\Chrome\User Data\Default\Bookmarks'
    importGoogleClient = Join-Path $fixture 'fixture.json'
}

function Assert-ImportPicker([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Invoke-ImportDialog([Diagnostics.Process]$App,[string]$Operation,[string]$Action) {
    $driver = [Windows.Automation.AutomationElement]
    $desc = [Windows.Automation.TreeScope]::Descendants
    $owner = [Windows.Automation.PropertyCondition]::new($driver::ProcessIdProperty,[int]$App.Id)
    $windows = [Windows.Automation.AndCondition]::new($owner,
        [Windows.Automation.PropertyCondition]::new($driver::ClassNameProperty,'#32770'))
    $id = $driver::AutomationIdProperty
    $kind = $driver::ControlTypeProperty
    $edits = [Windows.Automation.AndCondition]::new($owner,
        [Windows.Automation.PropertyCondition]::new($kind,[Windows.Automation.ControlType]::Edit))
    $buttonId = @{Pick='1';Cancel='2';Yes='6';No='7'}[$Action]
    $buttonFilter = [Windows.Automation.AndCondition]::new($owner,
        [Windows.Automation.AndCondition]::new(
            [Windows.Automation.PropertyCondition]::new($driver::ClassNameProperty,'Button'),
            [Windows.Automation.PropertyCondition]::new($id,[string]$buttonId)))
    $title = if ($Action -in 'Yes','No') { 'Sillage *Confirmer*import*' }
        elseif ($Operation -eq 'chromeBookmarks') { 'Chrome *Bookmarks*' }
        elseif ($Operation -eq 'passwordImport') { 'Sillage *export Google ou Chrome*' }
        else { 'Sillage *client Google de bureau*' }
    $stage = 'dialogue'
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (!$App.HasExited -and $watch.ElapsedMilliseconds -lt 20000) {
        Start-Sleep -Milliseconds 100
        $dialogs = $driver::RootElement.FindAll([Windows.Automation.TreeScope]::Children,$windows)
        foreach ($dialog in $dialogs) {
            if ($App.HasExited) { break }
            try {
                if ($dialog.Current.ProcessId -ne $App.Id -or $dialog.Current.Name -notlike $title) { continue }
                $stage = "bouton $buttonId"
                $button = $dialog.FindFirst($desc,$buttonFilter)
                if (!$button -or $button.Current.ProcessId -ne $App.Id) { continue }
                if ($Action -eq 'Pick') {
                    $stage = 'nom du fichier'
                    $edit = $null
                    foreach ($control in @('FileNameControlHost','1148','1152','1153')) {
                        $hostControl = $dialog.FindFirst($desc,[Windows.Automation.PropertyCondition]::new($id,$control))
                        if ($hostControl -and $hostControl.Current.ProcessId -eq $App.Id) {
                            $edit = $hostControl.FindFirst([Windows.Automation.TreeScope]::Subtree,$edits)
                            if ($edit -and $edit.Current.ProcessId -eq $App.Id) { break }
                        }
                    }
                    if (!$edit -or !$edit.Current.IsEnabled -or $edit.Current.ProcessId -ne $App.Id) { continue }
                    $expected = $targets[$Operation]
                    $value = $edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
                    if ($App.HasExited -or $edit.Current.ProcessId -ne $App.Id) { throw 'Selecteur perdu.' }
                    $value.SetValue($expected)
                    Start-Sleep -Milliseconds 220
                    Assert-ImportPicker ($value.Current.Value -ceq $expected) 'Le chemin synthetique ne correspond pas.'
                } elseif ($Action -in 'Yes','No') {
                    $stage = 'bilan avant validation'
                    $labels = $dialog.FindAll($desc,[Windows.Automation.AndCondition]::new($owner,
                        [Windows.Automation.PropertyCondition]::new($kind,[Windows.Automation.ControlType]::Text)))
                    $summary = ($labels | ForEach-Object {$_.Current.Name}) -join ' '
                    if (!$summary) { continue }
                    Assert-ImportPicker ($summary -match '(?s)Lignes lues\s+5\b.*Fiches .*?ajouter\s+1\b.*Doublons\s+1\b.*Lignes en conflit\s+2\b.*Lignes non prises en charge\s+1\b') 'Compteurs de confirmation incorrects.'
                    Assert-ImportPicker ($summary -notmatch 'example\.com|FICTIF|fixture\.csv') 'Le bilan expose des donnees.'
                    Assert-ImportPicker (!(Test-Path -LiteralPath $vault)) 'Ecriture avant confirmation.'
                }
                $stage = 'validation'
                Assert-ImportPicker (!$App.HasExited -and $dialog.Current.ProcessId -eq $App.Id -and
                    $button.Current.ProcessId -eq $App.Id -and $button.Current.IsEnabled) 'Validation hors du test refusee.'
                $invoke = $null
                if ($button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)) {
                    $invoke.Invoke()
                } elseif ($Action -eq 'Pick') {
                    [SillageImportButton]::Open($dialog.Current.NativeWindowHandle,$button.Current.NativeWindowHandle,$App.Id)
                } else { throw 'Action du bouton indisponible.' }
                return
            } catch [Windows.Automation.ElementNotAvailableException] {
                # Le dialogue precedent vient de disparaitre.
                continue
            }
        }
    }
    throw "Selecteur Windows inaccessible ($Operation, $Action, $stage)."
}

function Invoke-ImportRequest([hashtable]$Request,[string]$Action='') {
    $Request.profile = $profileId
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $copy
    $start.WorkingDirectory = $fixture
    $start.Arguments = 'chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables.Clear()
    foreach ($name in @('SystemRoot','windir','SystemDrive','ComSpec','ProgramFiles','ProgramFiles(x86)','ProgramData')) {
        $start.EnvironmentVariables[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    $start.EnvironmentVariables['Path'] = "$env:SystemRoot\System32;$env:SystemRoot"
    foreach ($name in @('LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP')) {
        $start.EnvironmentVariables[$name] = Join-Path $fixture $name
    }
    $start.EnvironmentVariables['HOME'] = Join-Path $fixture 'USERPROFILE'
    $process = [Diagnostics.Process]::Start($start)
    $buffer = [IO.MemoryStream]::new()
    try {
        $reading = $process.StandardOutput.BaseStream.CopyToAsync($buffer)
        $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Request -Depth 10 -Compress))
        $stream = $process.StandardInput.BaseStream
        $stream.Write([BitConverter]::GetBytes([uint32]$bytes.Length),0,4)
        $stream.Write($bytes,0,$bytes.Length)
        $stream.Flush()
        $stream.Close()
        if ($targets.ContainsKey($Request.op)) {
            if ($Action -eq 'Cancel') {
                Invoke-ImportDialog $process $Request.op 'Cancel'
            } else {
                Invoke-ImportDialog $process $Request.op 'Pick'
                if ($Action -in 'Yes','No') { Invoke-ImportDialog $process $Request.op $Action }
            }
        }
        if (!$process.WaitForExit(15000) -or $process.ExitCode -ne 0 -or !$reading.Wait(3000)) {
            throw "Echec du processus natif ($($Request.op))."
        }
        $frame = $buffer.ToArray()
        Assert-ImportPicker ($frame.Length -ge 6 -and [BitConverter]::ToUInt32($frame,0) -eq $frame.Length-4) 'Trame native incorrecte.'
        $text = [Text.Encoding]::UTF8.GetString($frame,4,$frame.Length-4)
        Assert-ImportPicker ($text -notmatch 'FICTIF|synthetic-client|fixture\.csv|fixture\.json') 'Information inattendue dans la reponse.'
        $reply = ConvertFrom-Json -InputObject $text
        Assert-ImportPicker ($reply.ok -eq $true) "Requete native refusee ($($Request.op))."
        return $reply.data
    } finally {
        if (!$process.HasExited) {
            $process.Kill()
            $null = $process.WaitForExit(3000)
        }
        $process.Dispose()
        $buffer.Dispose()
    }
}

$created = $null
try {
    if (Test-Path -LiteralPath $fixture) { throw 'Emplacement de test deja existant.' }
    $created = [IO.Directory]::CreateDirectory($fixture)
    Copy-Item -LiteralPath $source.FullName -Destination $copy
    foreach ($name in @('LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','LOCALAPPDATA\Google\Chrome\User Data\Default')) {
        $null = $created.CreateSubdirectory($name)
    }
    foreach ($name in @('Desktop','Documents','Downloads','Pictures')) {
        $null = $created.CreateSubdirectory("USERPROFILE\$name")
    }
    $csv = @'
name,url,username,password,note
Demo,https://example.com/a,demo,FICTIF-demo,
Demo,https://example.com/b,demo,FICTIF-demo,
Demo,https://example.com,other,FICTIF-a,
Demo,https://example.com,other,FICTIF-b,
Demo,http://example.com,other,FICTIF-http,
'@
    $google = '{"installed":{"client_id":"synthetic-client-000.apps.googleusercontent.com","client_secret":"FICTIF-fixture"}}'
    $bookmarks = '{"roots":{"bookmark_bar":{"name":"Tests","type":"folder","children":[{"name":"Page de test","type":"url","url":"https://example.com/document"},{"name":"Exclu","type":"url","url":"https://example.com/?token=FICTIF"}]}}}'
    $utf = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText($targets.passwordImport,$csv,$utf)
    [IO.File]::WriteAllText($targets.importGoogleClient,$google,$utf)
    [IO.File]::WriteAllText($targets.chromeBookmarks,$bookmarks,$utf)
    $hello = Invoke-ImportRequest @{op='hello'}
    Assert-ImportPicker ($hello.name -eq 'Sillage') 'Binaire inattendu.'
    foreach ($action in @('Cancel','No')) {
        $cancelled = Invoke-ImportRequest @{op='passwordImport'} $action
        Assert-ImportPicker ($cancelled.cancelled -and $cancelled.imported -eq 0 -and
            !(Test-Path -LiteralPath $vault)) 'Coffre modifie apres annulation.'
        Write-Output "OK CSV - annulation $action sans ecriture."
    }
    $confirmed = Invoke-ImportRequest @{op='passwordImport'} 'Yes'
    Assert-ImportPicker (!$confirmed.cancelled -and $confirmed.total -eq 5 -and $confirmed.imported -eq 1 -and
        $confirmed.duplicates -eq 1 -and $confirmed.conflicts -eq 2 -and $confirmed.ignored -eq 1) 'Import CSV incomplet.'
    $encrypted = [IO.File]::ReadAllBytes((Join-Path $vault "$profileId-passwords.dpapi"))
    Assert-ImportPicker ($encrypted.Length -gt 0 -and [Text.Encoding]::ASCII.GetString($encrypted) -notmatch 'FICTIF|example\.com') 'Fichier de coffre incorrect.'
    $entries = @(Invoke-ImportRequest @{op='vaultList';kind='passwords'})
    Assert-ImportPicker ($entries.Count -eq 1 -and $entries[0].url -ceq 'https://example.com' -and
        $entries[0].username -ceq 'demo' -and $entries[0].PSObject.Properties.Name -notcontains 'password') 'Fiche du coffre incorrecte.'
    Assert-ImportPicker ([IO.File]::ReadAllText($targets.passwordImport) -ceq $csv) 'Le CSV source a change.'
    Write-Output 'OK CSV - confirmation Windows, compteurs, DPAPI, une fiche, aucune valeur sensible retournee.'
    $client = Invoke-ImportRequest @{op='importGoogleClient';provider='google'}
    $verified = Invoke-ImportRequest @{op='status';provider='google'}
    Assert-ImportPicker ($client.customClient -and $verified.configured -and $verified.customClient -and !$verified.connected) 'Client synthetique non enregistre.'
    Write-Output 'OK JSON - client de bureau synthetique enregistre localement, sans connexion.'
    $result = Invoke-ImportRequest @{op='chromeBookmarks'}
    Assert-ImportPicker ($result.items.Count -eq 1 -and $result.items[0].title -ceq 'Page de test' -and
        $result.items[0].url -ceq 'https://example.com/document' -and $result.items[0].path[0] -ceq 'Tests') 'Favoris synthetiques incorrects.'
    Write-Output "OK Sillage $($hello.version) - Bookmarks, arborescence et filtrage."
} finally {
    if ($null -ne $created) {
        $resolved = Get-Item -LiteralPath $fixture
        if ($resolved.Parent.FullName -ne $cache.FullName -or $resolved.Name -cne "import-picker-$testId" -or
            ($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Nettoyage refuse, emplacement de test inattendu.'
        }
        Remove-Item -LiteralPath $resolved.FullName -Recurse -Force
    }
}
