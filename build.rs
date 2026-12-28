fn main() -> std::io::Result<()> {
    println!("cargo:rerun-if-changed=extension/RustChrome.ico");
    winresource::WindowsResource::new()
        .set_icon("extension/RustChrome.ico")
        .set("FileDescription", "RustChrome")
        .set("ProductName", "RustChrome")
        .set("InternalName", "RustChrome")
        .set("OriginalFilename", "RustChrome.exe")
        .compile()
}
