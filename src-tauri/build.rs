fn main() {
    // Ressourcenordner der Inhaltspakete muss für tauri_build existieren (Inhalt erzeugt studio-pack).
    let _ = std::fs::create_dir_all("../content");
    // Material der Inhaltsschlüssel (von `studio-pack` erzeugt, gitignored). Fehlt es, baut das
    // Programm ohne Zugriff auf Inhalte; ein Release-Bau bricht in scripts/release.mjs ab.
    println!("cargo::rustc-check-cfg=cfg(has_material)");
    println!("cargo:rerun-if-changed=src/keys/material.generated.rs");
    if std::path::Path::new("src/keys/material.generated.rs").exists() {
        println!("cargo:rustc-cfg=has_material");
    }
    // `cpal` refers to functions of CoreAudio that exist only from macOS 14.2 (process taps, which
    // Studio does not use). Linked weakly, they are null on older systems instead of a missing
    // symbol, so the app starts from macOS 12 whatever way the linker binds them.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-bins=-Wl,-weak_framework,CoreAudio");
    }
    tauri_build::build()
}
