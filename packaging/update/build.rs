fn main() -> std::io::Result<()> {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return Ok(());
    }
    const ICON: &str = "../../extension/RustChrome.ico";
    println!("cargo:rerun-if-changed={ICON}");
    winresource::WindowsResource::new()
        .set_icon(ICON)
        .set("FileDescription", "Mise à jour de RustChrome")
        .set("ProductName", "RustChrome")
        .set("InternalName", "RustChromeUpdate")
        .set("OriginalFilename", "RustChromeUpdate.exe")
        .compile()
}
