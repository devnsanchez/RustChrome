# Dot-source before invoking Cargo from the Windows packaging scripts.
function Invoke-RustChromeReleaseBuild {
    param([string[]] $CargoArguments)
    $prior = $env:CARGO_ENCODED_RUSTFLAGS
    $sep = [char]31
    $flags = @()
    if ($prior) { $flags += $prior.Split($sep) }
    elseif ($env:RUSTFLAGS) { $flags += $env:RUSTFLAGS.Split(' ', [StringSplitOptions]::RemoveEmptyEntries) }
    # Last matching mapping wins. The encoded format keeps paths with spaces intact.
    $remap = [ordered]@{}
    $remap[$env:USERPROFILE] = '/build/user'
    $remap[(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path] = '/build/source'
    $cargoDir = if ($env:CARGO_HOME) {$env:CARGO_HOME} else {Join-Path $env:USERPROFILE '.cargo'}
    $remap[[IO.Path]::GetFullPath($cargoDir)] = '/build/cargo'
    if ($env:RUSTUP_HOME) { $remap[[IO.Path]::GetFullPath($env:RUSTUP_HOME)] = '/build/toolchains' }
    foreach ($entry in $remap.GetEnumerator()) {
        $flags += "--remap-path-prefix=$($entry.Key)=$($entry.Value)"
    }
    try {
        $env:CARGO_ENCODED_RUSTFLAGS = $flags -join $sep
        & cargo.exe build --release --locked @CargoArguments
        if ($LASTEXITCODE) { throw 'RustChrome release build failed.' }
    } finally {
        $env:CARGO_ENCODED_RUSTFLAGS = $prior
    }
}
