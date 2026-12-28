# Run the same offline test against a source snapshot or the working tree.
param([string]$Source = (Join-Path $PSScriptRoot '..'),
      [Parameter(Mandatory)][string]$Reference,
      [Parameter(Mandatory)][ValidatePattern('^[a-z][a-z0-9]{0,20}$')][string]$Label)
$ErrorActionPreference='Stop'
$project=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$sourceRoot=(Resolve-Path -LiteralPath $Source).Path
$case=Join-Path $project ".cache\native-cost-$Label"
if (Test-Path -LiteralPath $case) {throw 'Use a fresh label.'}
$null=New-Item -ItemType Directory -Path "$case\extension"
# A reference snapshot may predate the rename. Use its own build script and icon.
$icon = if (Test-Path -LiteralPath "$sourceRoot\extension\RustChrome.ico") {'extension\RustChrome.ico'} else {'extension\sillage.ico'}
foreach($file in 'src',$icon,'Cargo.lock','build.rs','engine-release.json'){
    Copy-Item -LiteralPath (Join-Path $sourceRoot $file) -Destination (Join-Path $case $file) -Recurse
}
$toml=[IO.File]::ReadAllText("$sourceRoot\Cargo.toml").Replace('path = "cloud"','path = "../../cloud"')
[IO.File]::WriteAllText("$case\Cargo.toml",$toml)
Copy-Item -LiteralPath "$PSScriptRoot\native-perf\merge.rs" -Destination "$case\native-perf.rs"
$before = [IO.File]::ReadAllText((Resolve-Path -LiteralPath (Join-Path $Reference 'src\sync.rs')).Path)
if (!$before.Contains('fn exchange_using(')) { throw 'Reference source incompatible' }
[IO.File]::WriteAllText("$case\reference.rs", $before.Replace('fn exchange_using(', 'pub(super) fn exchange_using('))
Add-Content -LiteralPath "$case\src\sync.rs" -Value '
#[cfg(test)]
#[path = "../native-perf.rs"]
mod native_perf;'
. "$project\tools\Gnu.ps1"
$lines=& cargo.exe test --release --locked --offline --manifest-path "$case\Cargo.toml" -j 2 -- sync::native_perf::merge_cost --ignored --nocapture --test-threads=1
$lines
if($LASTEXITCODE){throw 'Test failed'}
$data=($lines | Select-String 'PERF_RESULT (.*)$').Matches.Groups[1].Value
if(!$data){throw 'Result missing'}
[IO.File]::WriteAllText("$case\results.json",$data)
