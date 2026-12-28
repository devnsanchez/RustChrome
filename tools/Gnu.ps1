# Source this file in a dedicated PowerShell process. It leaves the global
# Rust default and system PATH untouched.
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$cache=Join-Path $root '.cache'
$null=New-Item -ItemType Directory -Force -Path $cache
$folder='llvm-mingw-20261215-ucrt-x86_64'
$archive=Join-Path $cache "$folder.zip"
$bin=Join-Path $cache "$folder\bin"
if(!(Test-Path -LiteralPath $archive)){
    & curl.exe -fsSL --retry 2 -o $archive "https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/$folder.zip"
    if($LASTEXITCODE){throw 'LLVM download failed.'}
}
if((Get-FileHash -LiteralPath $archive).Hash -ne '3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797'){
    throw 'LLVM archive checksum mismatch.'
}
if(!(Test-Path -LiteralPath "$bin\x86_64-w64-mingw32-gcc.exe")){
    & tar.exe -xf $archive -C $cache
    if($LASTEXITCODE){throw 'LLVM extraction failed.'}
}
$env:RUSTUP_TOOLCHAIN='stable-x86_64-pc-windows-gnu'
$env:CARGO_TARGET_DIR=Join-Path $cache 'gnu'
$env:PATH="$bin;$env:PATH"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$bin\x86_64-w64-mingw32-gcc.exe"
$env:CC_x86_64_pc_windows_gnu="$bin\x86_64-w64-mingw32-gcc.exe"
$env:AR_x86_64_pc_windows_gnu="$bin\llvm-ar.exe"
$env:WINDRES="$bin\x86_64-w64-mingw32-windres.exe"
$env:AR="$bin\llvm-ar.exe"
$env:RUSTFLAGS='-C link-self-contained=yes'
