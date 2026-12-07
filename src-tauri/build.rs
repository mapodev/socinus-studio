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
    tauri_build::build()
}
