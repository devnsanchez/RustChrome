# Run on the distributor's signing workstation after signing the final executable.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][uri]$InstallerUrl,
    [Parameter(Mandatory)][string]$SigningKey,
    [string]$OpenSSL = 'openssl.exe'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $InstallerUrl.IsAbsoluteUri -or $InstallerUrl.Scheme -ne 'https' -or
    $InstallerUrl.UserInfo -or $InstallerUrl.Fragment) {
    throw 'The installer must be served from an HTTPS URL without embedded credentials or fragment.'
}
$file = Get-Item -LiteralPath $Installer
$key = Get-Item -LiteralPath $SigningKey
$version = $file.VersionInfo.ProductVersion
if ($file.VersionInfo.ProductName -ne 'RustChrome' -or $version -notmatch '^\d+\.\d+\.\d+$' -or
    $file.Length -gt 1GB -or $file.Name -ne "RustChrome-Setup-$version-x64.exe") {
    throw 'Check the setup file name, size and version metadata.'
}
if (-not $env:SILLAGE_UPDATE_KEY) { throw 'Set SILLAGE_UPDATE_KEY to the pinned distributor public key.' }
$work = Join-Path $PSScriptRoot '.cache'
$null = New-Item -ItemType Directory -Force -Path $work
$pub = Join-Path $work 'release-public.der'
$payload = Join-Path $work 'release-payload.json'
$signature = Join-Path $work 'release.sig'
& $OpenSSL pkey -in $key.FullName -pubout -outform DER -out $pub
if ($LASTEXITCODE -ne 0) { throw 'Cannot load the signing key.' }
$der = [IO.File]::ReadAllBytes($pub)
if ($der.Length -ne 44 -or [BitConverter]::ToString($der,0,12) -ne '30-2A-30-05-06-03-2B-65-70-03-21-00' -or
    [Convert]::ToBase64String($der,12,32) -cne $env:SILLAGE_UPDATE_KEY) {
    throw 'The signing key does not match the Ed25519 key embedded in the updater.'
}
$hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
$hashBytes = [byte[]]@(for ($i=0; $i -lt $hash.Length; $i+=2) { [Convert]::ToByte($hash.Substring($i,2),16) })
$body = [ordered]@{
    target='sillage-windows-x64-stable'
    version=$version
    url=$InstallerUrl.AbsoluteUri
    bytes=$file.Length
    sha256=[Convert]::ToBase64String($hashBytes)
} | ConvertTo-Json -Compress
[IO.File]::WriteAllText($payload,$body,[Text.UTF8Encoding]::new($false))
& $OpenSSL pkeyutl -sign -rawin -inkey $key.FullName -in $payload -out $signature
if ($LASTEXITCODE -ne 0) { throw 'Ed25519 signature failed.' }
& $OpenSSL pkeyutl -verify -rawin -pubin -keyform DER -inkey $pub -in $payload -sigfile $signature
if ($LASTEXITCODE -ne 0) { throw 'Ed25519 verification failed.' }
$envelope = [ordered]@{
    payload=[Convert]::ToBase64String([IO.File]::ReadAllBytes($payload))
    signature=[Convert]::ToBase64String([IO.File]::ReadAllBytes($signature))
} | ConvertTo-Json -Compress
[IO.File]::WriteAllText(($file.FullName+'.sha256'), ($hash.ToLowerInvariant()+'  '+$file.Name+[Environment]::NewLine), [Text.Encoding]::ASCII)
$dest = Join-Path $file.DirectoryName 'stable.json'
[IO.File]::WriteAllText($dest, $envelope, [Text.UTF8Encoding]::new($false))
Get-Item -LiteralPath $dest
