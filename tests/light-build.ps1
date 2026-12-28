# Create a test-only launcher and extension with a separate native messaging
# name. Never point the installed browser's native key at a test directory.
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-z][a-z0-9]{0,20}$')][string]$Label,
  [string]$Source = (Join-Path $PSScriptRoot '..')
)
$ErrorActionPreference='Stop'
$project=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$sourceRoot=(Resolve-Path -LiteralPath $Source).Path
$case=Join-Path $project ".cache\light-$Label"
if(Test-Path -LiteralPath $case){ throw 'Use a fresh label.' }
$null=New-Item -ItemType Directory -Path $case
foreach ($file in 'src','extension','Cargo.lock','build.rs','engine-release.json'){
    Copy-Item -LiteralPath (Join-Path $sourceRoot $file) -Destination $case -Recurse
}
$toml=[IO.File]::ReadAllText("$sourceRoot\Cargo.toml").Replace('path = "cloud"','path = "../../cloud"').Replace('[package]',"[package]`nautobins = false")
$toml += "`n[[bin]]`nname = `"sillage_light_test`"`npath = `"src/main.rs`"`n"
[IO.File]::WriteAllText("$case\Cargo.toml",$toml)
foreach ($file in 'src\main.rs','extension\worker.js'){
    $code=[IO.File]::ReadAllText("$case\$file")
    if ($code.Split('fr.sillage.browser').Count -ne 2){ throw 'Unexpected host count.' }
    [IO.File]::WriteAllText("$case\$file",$code.Replace('fr.sillage.browser',"fr.sillage.lighttest_$Label"))
}
. "$project\tools\Gnu.ps1"
cargo.exe build --release --locked --offline --manifest-path "$case\Cargo.toml" --bin sillage_light_test -j 2
if($LASTEXITCODE){throw 'Build failed'}
Copy-Item -LiteralPath "$project\.cache\gnu\release\sillage_light_test.exe" -Destination "$case\RustChrome.exe"
(Get-FileHash -LiteralPath "$case\RustChrome.exe").Hash
