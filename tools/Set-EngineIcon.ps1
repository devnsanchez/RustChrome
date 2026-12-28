# Brand only a fresh build of the pinned engine archive. Never load its code.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Bundle, [switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$bundle = (Resolve-Path -LiteralPath $Bundle).ProviderPath
$pin = Get-Content -LiteralPath "$root\engine-release.json" -Raw | ConvertFrom-Json
if ($pin.tag -notmatch '^v(\d+\.\d+\.\d+\.\d+)-r\d+$') { throw 'Bad engine version.' }
$bin = Join-Path $bundle 'engine\Chrome-bin'
$exe = Join-Path $bin 'RustChrome.exe'
$original = Join-Path $bin 'chrome.exe'
$version = $Matches[1]
$dir = Join-Path $bin $version
$dll = Join-Path $dir 'chrome.dll'
# Helper filenames are an internal interface of the engine. Their icon,
# FileDescription and ProductName determine how Windows presents them.
$helpers = @("$bin\chrome_proxy.exe", "$dir\chrome_pwa_launcher.exe", "$dir\notification_helper.exe",
             "$dir\chrome_elf.dll", "$dir\chrome_wer.dll", "$dir\eventlog_provider.dll")
if (!$VerifyOnly) {
    if ((Split-Path -Parent $bundle) -ne "$root\.cache" -or (Split-Path -Leaf $bundle) -notmatch '^bundle-[a-f0-9]{32}$') {
        throw 'Only the temporary Build.ps1 bundle may be modified.'
    }
    foreach ($path in (@("$root\.cache",$bundle,"$bundle\engine",$bin,$dir,$original,$dll) + $helpers)) {
        if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Unexpected link in bundle: $path"
        }
    }
    if (Test-Path -LiteralPath $exe) { throw 'Unexpected engine executable.' }
    Move-Item -LiteralPath $original -Destination $exe
}
if (Test-Path -LiteralPath $original) { throw 'Unbranded engine executable found.' }

if (!('RustChromeEngineResources' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class RustChromeEngineResources {
    const string K = "kernel32.dll";
    const ushort Lang = 1033;
    const int Icon = 3, Group = 14, Version = 16;
    const string Brand = "RustChrome";
    [DllImport(K, SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryExW(string path, IntPtr file, uint flags);
    [DllImport(K)] static extern bool FreeLibrary(IntPtr module);
    [DllImport(K, SetLastError=true)] static extern IntPtr FindResourceExW(IntPtr module, IntPtr type, IntPtr name, ushort lang);
    [DllImport(K, SetLastError=true)] static extern uint SizeofResource(IntPtr module, IntPtr res);
    [DllImport(K, SetLastError=true)] static extern IntPtr LoadResource(IntPtr module, IntPtr res);
    [DllImport(K)] static extern IntPtr LockResource(IntPtr data);
    [DllImport(K, SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr BeginUpdateResourceW(string path, bool deleteExisting);
    [DllImport(K, SetLastError=true)] static extern bool UpdateResourceW(IntPtr update, IntPtr type, IntPtr name, ushort lang, byte[] bytes, uint count);
    [DllImport(K, SetLastError=true)] static extern bool EndUpdateResourceW(IntPtr update, bool discard);

    static IntPtr Check(IntPtr handle) {
        if (handle == IntPtr.Zero) throw new Win32Exception();
        return handle;
    }
    static byte[] Read(IntPtr module, int type, IntPtr name) {
        var res = Check(FindResourceExW(module, (IntPtr)type, name, Lang));
        var bytes = new byte[SizeofResource(module, res)];
        var data = Check(LockResource(Check(LoadResource(module, res))));
        Marshal.Copy(data, bytes, 0, bytes.Length);
        return bytes;
    }
    static void Write(IntPtr update, int type, IntPtr name, byte[] bytes) {
        if (!UpdateResourceW(update, (IntPtr)type, name, Lang, bytes, (uint)bytes.Length))
            throw new Win32Exception();
    }

    // VS_VERSION_INFO is a tree of DWORD-aligned records. Update the string
    // values only, preserving numeric versions, translations and copyright.
    static int Align(int n) { return (n + 3) & ~3; }
    static byte[] VersionBlock(byte[] data, int start, int end, bool main) {
        int length = BitConverter.ToUInt16(data, start);
        int count = BitConverter.ToUInt16(data, start + 2);
        bool text = BitConverter.ToUInt16(data, start + 4) == 1;
        if (length < 8 || start + length > end) throw new InvalidDataException("Invalid version record.");
        int keyEnd = start + 6;
        while (BitConverter.ToUInt16(data, keyEnd) != 0) keyEnd += 2;
        string key = Encoding.Unicode.GetString(data, start + 6, keyEnd - start - 6);
        int value = Align(keyEnd + 2);
        int size = count * (text ? 2 : 1);
        if (value + size > start + length) throw new InvalidDataException("Invalid version value.");
        string replacement = null;
        switch (key) {
            case "CompanyName": case "CompanyShortName": case "FileDescription":
            case "ProductName": case "ProductShortName": replacement = Brand; break;
            case "InternalName": if (main) replacement = Brand; break;
            case "OriginalFilename": if (main) replacement = Brand + ".exe"; break;
        }
        using (var output = new MemoryStream()) {
            output.Write(data, start, value - start);
            if (replacement != null) {
                if (!text || count == 0) throw new InvalidDataException("Unexpected version field: " + key);
                byte[] bytes = Encoding.Unicode.GetBytes(replacement + "\0");
                output.Write(bytes, 0, bytes.Length);
                count = bytes.Length / 2;
            } else {
                output.Write(data, value, size);
            }
            for (int child = Align(value + size); child < start + length;) {
                while (output.Length % 4 != 0) output.WriteByte(0);
                var bytes = VersionBlock(data, child, start + length, main);
                output.Write(bytes, 0, bytes.Length);
                child = Align(child + BitConverter.ToUInt16(data, child));
            }
            var result = output.ToArray();
            BitConverter.GetBytes(checked((ushort)result.Length)).CopyTo(result, 0);
            BitConverter.GetBytes(checked((ushort)count)).CopyTo(result, 2);
            return result;
        }
    }

    static byte[] BrandedVersion(string path, bool main) {
        var module = Check(LoadLibraryExW(path, IntPtr.Zero, 0x60));
        try {
            var data = Read(module, Version, (IntPtr)1);
            return VersionBlock(data, 0, data.Length, main);
        } finally { FreeLibrary(module); }
    }

    // Both main groups own RT_ICON IDs 1..7. Leave incognito, document and other groups intact.
    static void Inspect(string path, IntPtr name, byte[] group, byte[][] images, bool verify) {
        // LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE | LOAD_LIBRARY_AS_IMAGE_RESOURCE
        var module = Check(LoadLibraryExW(path, IntPtr.Zero, 0x60));
        try {
            var actual = Read(module, Group, name);
            if (actual.Length != group.Length || !actual.Take(6).SequenceEqual(group.Take(6)))
                throw new InvalidDataException("Unexpected main icon group: " + path);
            for (int i = 0; i < images.Length; i++) {
                int entry = 6 + i * 14;
                var image = Read(module, Icon, (IntPtr)(i + 1));
                if (BitConverter.ToUInt16(actual, entry + 12) != i + 1 || BitConverter.ToInt32(actual, entry + 8) != image.Length)
                    throw new InvalidDataException("Unexpected icon layout: " + path);
                if (verify && !image.SequenceEqual(images[i]))
                    throw new InvalidDataException("Icon image mismatch: " + path);
            }
            if (verify && !actual.SequenceEqual(group)) throw new InvalidDataException("Icon group mismatch: " + path);
        } finally { FreeLibrary(module); }
    }

    public static void Apply(string exe, string dll, string[] helpers, string iconPath, bool verifyOnly) {
        var ico = File.ReadAllBytes(iconPath);
        int[] sizes = { 16, 24, 32, 48, 64, 128, 256 };
        var images = new byte[sizes.Length][];
        var group = new byte[6 + sizes.Length * 14];
        if (BitConverter.ToInt32(ico, 0) != 65536 || BitConverter.ToUInt16(ico, 4) != sizes.Length)
            throw new InvalidDataException("Expected a seven-size RustChrome ICO.");
        Array.Copy(ico, group, 6);
        for (int i = 0; i < sizes.Length; i++) {
            // ICO uses a 32-bit file offset, RT_GROUP_ICON uses a 16-bit resource ID.
            int src = 6 + 16 * i, dest = 6 + 14 * i;
            int length = BitConverter.ToInt32(ico, src + 8), offset = BitConverter.ToInt32(ico, src + 12);
            if (ico[src] != sizes[i] % 256 || ico[src] != ico[src+1] || BitConverter.ToUInt16(ico, src+6) != 32 ||
                length <= 0 || offset < 6 + 16 * sizes.Length || offset > ico.Length - length)
                throw new InvalidDataException("Invalid RustChrome ICO entry.");
            Array.Copy(ico, src, group, dest, 12);
            group[dest + 12] = (byte)(i + 1);
            images[i] = new byte[length];
            Array.Copy(ico, offset, images[i], 0, length);
        }

        var main = Marshal.StringToHGlobalUni("IDR_MAINFRAME");
        try {
            foreach (var path in new[] { exe, dll }.Concat(helpers)) {
                // In the pinned engine the PWA launcher has one generic icon
                // (group 1). The proxy and notification helper have none.
                bool primary = path == exe || path == dll;
                bool icons = primary || path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase);
                var name = path == exe ? main : (IntPtr)(path == dll ? 101 : 1);
                if (!verifyOnly) {
                    if (primary) Inspect(path, name, group, images, false);
                    var version = BrandedVersion(path, path == exe);
                    var update = Check(BeginUpdateResourceW(path, false));
                    try {
                        Write(update, Version, (IntPtr)1, version);
                        if (icons) {
                            for (int i = 0; i < images.Length; i++) Write(update, Icon, (IntPtr)(i + 1), images[i]);
                            Write(update, Group, name, group);
                        }
                    } catch { EndUpdateResourceW(update, true); throw; }
                    if (!EndUpdateResourceW(update, false)) throw new Win32Exception();
                }
                if (icons) Inspect(path, name, group, images, true);
            }
        } finally { Marshal.FreeHGlobal(main); }
    }
}
'@
}
[RustChromeEngineResources]::Apply($exe, $dll, $helpers, "$bundle\extension\RustChrome.ico", $VerifyOnly.IsPresent)
foreach ($path in (@($exe,$dll) + $helpers)) {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
    if ($info.FileDescription -cne 'RustChrome' -or $info.ProductName -cne 'RustChrome' -or
        $info.CompanyName -cne 'RustChrome' -or $info.ProductVersion -ne $version -or
        $info.OriginalFilename -cne (Split-Path -Leaf $path) -or
        ($path -eq $exe -and $info.InternalName -cne 'RustChrome')) {
        throw "Unexpected Windows version information: $path"
    }
}
Write-Output 'OK - RustChrome icons and Windows product details verified.'
