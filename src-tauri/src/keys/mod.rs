//! Schlüssel der Inhaltspakete (docs/adr/0001-inhaltsschutz.md).
//!
//! Verfahren 1 der Socinus Bible (dort ADR 0010), erweitert um einen Schlüssel je Datei:
//!
//! ```text
//! y[i] = a[p[i]] ⊕ b[p[i]] ⊕ c[p[i]]                 i = 0 … 31
//! K_f  = SHA-256( 0x01 ‖ y ‖ UTF-8(build_id) ‖ 0x00 ‖ UTF-8(dateiname) )
//! ```
//!
//! Das Material (`a`, `b`, `c`, `p`, `build_id`) erzeugt `studio-pack` bei jedem Paketbau neu und
//! schreibt es nach `material.generated.rs` (gitignored). Die Anteile stehen dort maskiert; der
//! Geheimwert `y` steht nirgends zusammenhängend. Ohne die Datei baut das Programm, kann aber keine
//! Inhalte öffnen (`material()` liefert `None`).

use sha2::{Digest, Sha256};

pub const METHOD: u8 = 0x01;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum KeyError {
    #[error("Permutation ist keine Permutation von 0..32")]
    BadPermutation,
    #[error("build_id ist leer")]
    EmptyBuildId,
    #[error("Dateiname ist leer")]
    EmptyFileName,
}

/// Das entmaskierte Material eines Paketbaus.
pub struct Material {
    pub a: [u8; 32],
    pub b: [u8; 32],
    pub c: [u8; 32],
    pub p: [u8; 32],
    pub build_id: String,
}

impl Drop for Material {
    fn drop(&mut self) {
        for byte in self.a.iter_mut().chain(self.b.iter_mut()).chain(self.c.iter_mut()) {
            // Flüchtiges Überschreiben, damit der Optimierer es nicht entfernt.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

fn check_permutation(p: &[u8; 32]) -> Result<(), KeyError> {
    let mut seen = [false; 32];
    for &v in p {
        let i = v as usize;
        if i >= 32 || seen[i] {
            return Err(KeyError::BadPermutation);
        }
        seen[i] = true;
    }
    Ok(())
}

/// Leitet den Rohschlüssel einer Inhaltsdatei ab.
pub fn derive_file_key(m: &Material, file_name: &str) -> Result<[u8; 32], KeyError> {
    check_permutation(&m.p)?;
    if m.build_id.is_empty() {
        return Err(KeyError::EmptyBuildId);
    }
    if file_name.is_empty() {
        return Err(KeyError::EmptyFileName);
    }
    let mut y = [0u8; 32];
    for i in 0..32 {
        let j = m.p[i] as usize;
        y[i] = m.a[j] ^ m.b[j] ^ m.c[j];
    }
    let mut h = Sha256::new();
    h.update([METHOD]);
    h.update(y);
    h.update(m.build_id.as_bytes());
    h.update([0u8]);
    h.update(file_name.as_bytes());
    for byte in y.iter_mut() {
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    Ok(h.finalize().into())
}

/// `PRAGMA key`-Wert im Rohschlüssel-Format von SQLCipher: `x'<64 hex>'`.
pub fn sqlcipher_key_literal(key: &[u8; 32]) -> String {
    format!("x'{}'", hex::encode(key))
}

/// Maske eines Anteils: SHA-256 über Salz und Anteilsnamen. Nur Verschleierung, kein Schutz für sich.
pub fn share_mask(salt: &[u8; 32], name: u8) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"sozzini-studio/mask/v1");
    h.update(salt);
    h.update([name]);
    h.finalize().into()
}

pub fn xor32(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = a[i] ^ b[i];
    }
    out
}

#[cfg(has_material)]
mod generated {
    include!("material.generated.rs");
}

/// Material dieses Programms, falls beim Bau vorhanden.
pub fn material() -> Option<Material> {
    #[cfg(has_material)]
    {
        use generated::*;
        // Konstanten nur über `black_box` lesen: Sonst faltet LLVM im Release die XOR-Kette zu einem
        // zusammenhängenden Geheimwert in `.rodata`, und die Anteile wären wertlos.
        let opaque = |arr: &'static [u8; 32]| -> [u8; 32] { std::hint::black_box(*std::hint::black_box(arr)) };
        let salt = opaque(&SALT);
        let p = xor32(&opaque(&PERM_MASKED), &share_mask(&salt, b'p'));
        Some(Material {
            a: xor32(&opaque(&SHARE_A_MASKED), &share_mask(&salt, b'a')),
            b: xor32(&opaque(&SHARE_B_MASKED), &share_mask(&salt, b'b')),
            c: xor32(&opaque(&SHARE_C_MASKED), &share_mask(&salt, b'c')),
            p,
            build_id: BUILD_ID.to_string(),
        })
    }
    #[cfg(not(has_material))]
    {
        None
    }
}

/// `build_id` des eingebauten Materials.
pub fn build_id() -> Option<&'static str> {
    #[cfg(has_material)]
    {
        Some(generated::BUILD_ID)
    }
    #[cfg(not(has_material))]
    {
        None
    }
}

/// Erwartete SHA-256 der Inhaltsdateien (Dateiname, Hex).
pub fn expected_hashes() -> &'static [(&'static str, &'static str)] {
    #[cfg(has_material)]
    {
        generated::FILE_HASHES
    }
    #[cfg(not(has_material))]
    {
        &[]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity() -> [u8; 32] {
        let mut p = [0u8; 32];
        for (i, v) in p.iter_mut().enumerate() {
            *v = i as u8;
        }
        p
    }

    #[test]
    fn derives_independent_keys_per_file() {
        let m = Material { a: [1; 32], b: [2; 32], c: [4; 32], p: identity(), build_id: "b1".into() };
        let k1 = derive_file_key(&m, "bible.szdb").unwrap();
        let k2 = derive_file_key(&m, "library.szdb").unwrap();
        assert_ne!(k1, k2);
        // Unabhängig nachgerechnet: y = 7…7
        let mut h = Sha256::new();
        h.update([1u8]);
        h.update([7u8; 32]);
        h.update(b"b1");
        h.update([0u8]);
        h.update(b"bible.szdb");
        let expected: [u8; 32] = h.finalize().into();
        assert_eq!(k1, expected);
    }

    #[test]
    fn rejects_bad_input() {
        let mut p = identity();
        p[3] = 4;
        let m = Material { a: [0; 32], b: [0; 32], c: [0; 32], p, build_id: "x".into() };
        assert_eq!(derive_file_key(&m, "f").unwrap_err(), KeyError::BadPermutation);
        let m = Material { a: [0; 32], b: [0; 32], c: [0; 32], p: identity(), build_id: String::new() };
        assert_eq!(derive_file_key(&m, "f").unwrap_err(), KeyError::EmptyBuildId);
    }

    #[test]
    fn permutation_changes_key() {
        let mut a = [0u8; 32];
        for (i, v) in a.iter_mut().enumerate() {
            *v = i as u8 * 3;
        }
        let m1 = Material { a, b: [0; 32], c: [0; 32], p: identity(), build_id: "x".into() };
        let mut rev = identity();
        rev.reverse();
        let m2 = Material { a, b: [0; 32], c: [0; 32], p: rev, build_id: "x".into() };
        assert_ne!(derive_file_key(&m1, "f").unwrap(), derive_file_key(&m2, "f").unwrap());
    }
}
