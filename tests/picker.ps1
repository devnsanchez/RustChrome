# Windows PowerShell or pwsh, in an interactive Windows session.
# Example: pwsh -File tests/picker.ps1 dist/RustChrome/RustChrome.exe
[CmdletBinding()]
param(
    [Parameter(Position=0)]
    [string] $Executable
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (!$Executable) { $Executable = Join-Path $PSScriptRoot '..\target\release\rustchrome.exe' }
$exe = Get-Item -LiteralPath $Executable
if ($exe.Name -ine 'rustchrome.exe' -or $exe.PSIsContainer) { throw 'Binaire RustChrome attendu.' }
$base = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
$cache = [IO.Directory]::CreateDirectory((Join-Path $base '.cache'))
if (($cache.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Cache redirige.' }
$testId = [guid]::NewGuid().ToString('N')
$fixture = Join-Path $cache.FullName "picker-$testId"
$profileId = [guid]::NewGuid().ToString()
$targets = @{folder = 'Sillage-fixture-A'; folder2 = 'Sillage-fixture-B'}

function Assert-PickerTest([bool]$Condition, [string]$Failure) {
    if (!$Condition) { throw $Failure }
}

function Invoke-PickerSelection([Diagnostics.Process]$App, [string]$Target) {
    $byProcess = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$App.Id)
    $byClass = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
    $selector = [Windows.Automation.AndCondition]::new($byProcess, $byClass)
    $desc = [Windows.Automation.TreeScope]::Descendants
    $id = [Windows.Automation.AutomationElement]::AutomationIdProperty
    $edits = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
    $buttons = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $stage = 'ouverture'
    while ($timer.ElapsedMilliseconds -lt 15000 -and !$App.HasExited) {
        Start-Sleep -Milliseconds 100
        $dialog = [Windows.Automation.AutomationElement]::RootElement.FindFirst(
            [Windows.Automation.TreeScope]::Children, $selector)
        if (!$dialog -or $dialog.Current.ProcessId -ne $App.Id -or $dialog.Current.Name -notlike 'Sillage *') { continue }
        $stage = 'champ de dossier'
        $edit = $null
        foreach ($control in @('1152', 'FolderNameControlHost', 'FileNameControlHost', '1148', '1153')) {
            $container = $dialog.FindFirst($desc,[Windows.Automation.PropertyCondition]::new($id,$control))
            if ($container) {
                $edit = $container.FindFirst([Windows.Automation.TreeScope]::Subtree,$edits)
                if ($edit -and $edit.Current.ProcessId -eq $App.Id) { break }
            }
        }
        if (!$edit -or $edit.Current.ProcessId -ne $App.Id -or !$edit.Current.IsEnabled) { continue }
        $stage = 'bouton de validation'
        $button = $dialog.FindFirst($desc,[Windows.Automation.AndCondition]::new(
            $buttons, [Windows.Automation.PropertyCondition]::new($id,'1')))
        if (!$button -or $button.Current.ProcessId -ne $App.Id) { continue }
        $value = $edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        $value.SetValue($Target)
        Start-Sleep -Milliseconds 180
        if ($App.HasExited -or $value.Current.Value -cne $Target -or !$button.Current.IsEnabled) {
            throw 'Dossier de test non confirme, aucune validation.'
        }
        $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
    throw "Selecteur Windows inaccessible ($stage)."
}

function Invoke-NativeTest([hashtable]$Request) {
    $Request.profile = $profileId
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $exe.FullName
    $start.WorkingDirectory = $fixture
    $start.Arguments = 'chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($name in @('LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP')) {
        $start.EnvironmentVariables[$name] = Join-Path $fixture $name
    }
    $process = [Diagnostics.Process]::Start($start)
    $buffer = [IO.MemoryStream]::new()
    try {
        $reading = $process.StandardOutput.BaseStream.CopyToAsync($buffer)
        $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Request -Depth 16 -Compress))
        $stream = $process.StandardInput.BaseStream
        $stream.Write([BitConverter]::GetBytes([uint32]$bytes.Length),0,4)
        $stream.Write($bytes,0,$bytes.Length)
        $stream.Flush()
        $stream.Close()
        if ($Request.op -eq 'connect') {
            Assert-PickerTest ($targets.ContainsKey($Request.provider)) 'Emplacement inattendu.'
            Invoke-PickerSelection $process (Join-Path $fixture $targets[$Request.provider])
        }
        if (!$process.WaitForExit(15000) -or $process.ExitCode -ne 0 -or !$reading.Wait(3000)) {
            throw "Echec du processus natif ($($Request.op))."
        }
        $frame = $buffer.ToArray()
        Assert-PickerTest ($frame.Length -ge 6 -and [BitConverter]::ToUInt32($frame,0) -eq $frame.Length-4) 'Trame native incorrecte.'
        $reply = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($frame,4,$frame.Length-4))
        Assert-PickerTest ($reply.ok -eq $true) "Requete native refusee ($($Request.op))."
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

$testDir = $null
try {
    if (Test-Path -LiteralPath $fixture) { throw 'Emplacement temporaire deja existant.' }
    $testDir = [IO.Directory]::CreateDirectory($fixture)
    foreach ($part in @('LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP') + $targets.Values) {
        $null = $testDir.CreateSubdirectory($part)
    }
    # IFileDialog needs an actual desktop even with a disposable user profile.
    foreach ($part in @('Desktop','Documents','Downloads','Pictures')) {
        $null = $testDir.CreateSubdirectory("USERPROFILE\$part")
    }
    $hello = Invoke-NativeTest @{op='hello'}
    Assert-PickerTest ($hello.name -eq 'Sillage') 'Reponse inattendue.'
    $bindings = @{}
    foreach ($slot in @('folder','folder2')) {
        $before = Invoke-NativeTest @{op='status'; provider=$slot}
        Assert-PickerTest ($before.configured -and !$before.connected) 'Le profil de test doit etre vierge.'
        $connection = Invoke-NativeTest @{op='connect'; provider=$slot}
        $status = Invoke-NativeTest @{op='status'; provider=$slot}
        Assert-PickerTest ($status.connected -and $status.hasKey -and !$status.needsKey -and
            $status.folderName -ceq $targets[$slot] -and $status.binding -ceq $connection.binding -and
            $status.binding -cmatch '^[0-9a-f]{64}$') "Etat du dossier incorrect ($slot)."
        $bindings[$slot] = $status.binding
        $request = @{
            op='sync'; provider=$slot; binding=$status.binding; categories=@('bookmarks')
            data=@{bookmarks=@(@{title="Test $slot";url="https://example.invalid/$slot";path=@()})}
        }
        $response = Invoke-NativeTest $request
        Assert-PickerTest ($response.changes.bookmarks.Count -eq 0) 'Marqueurs de retrait inattendus.'
        $location = Join-Path (Join-Path $fixture $targets[$slot]) 'Sillage-Sync'
        $files = @(Get-ChildItem -LiteralPath $location -Filter '*.sillage' -File)
        Assert-PickerTest ($files.Count -eq 2) 'Fichier initial ou synchronisation absente.'
        foreach ($file in $files) {
            $text = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($file.FullName))
            Assert-PickerTest ($text.StartsWith('SILLAGE') -and !$text.Contains('example.invalid')) 'Format de fichier inattendu.'
        }
        Write-Output "OK $slot - selecteur Windows, statut et synchronisation chiffree"
    }
    Assert-PickerTest ($bindings.folder -cne $bindings.folder2) 'Espaces non independants.'
    foreach ($slot in @('folder','folder2')) {
        $state = Invoke-NativeTest @{op='disconnect';provider=$slot}
        Assert-PickerTest (!$state.connected) 'Deconnexion incomplete.'
    }
    Write-Output "OK Sillage $($hello.version) - deux dossiers independants"
} finally {
    if ($null -ne $testDir) {
        $resolved = Get-Item -LiteralPath $fixture
        if ($resolved.Parent.FullName -ne $cache.FullName -or $resolved.Name -cne "picker-$testId" -or
            ($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Nettoyage refuse, emplacement temporaire inattendu.'
        }
        Remove-Item -LiteralPath $resolved.FullName -Recurse -Force
    }
}
