//! Nur für scripts/check-package.mjs: gibt die Geheimwerte dieses Baus als Hex aus, damit das
//! Prüfskript sicherstellen kann, dass keiner davon zusammenhängend im ausgelieferten Paket steht.
//! Wird nicht ausgeliefert (nicht in `bundle`), Ausgabe nie speichern.

use studio_lib::content::Db;
use studio_lib::keys::{derive_file_key, material};

fn main() {
    let m = material().expect("ohne Material gebaut");
    let mut y = [0u8; 32];
    for i in 0..32 {
        let j = m.p[i] as usize;
        y[i] = m.a[j] ^ m.b[j] ^ m.c[j];
    }
    println!("y {}", hex::encode(y));
    for db in Db::ALL {
        let k = derive_file_key(&m, db.file_name()).unwrap();
        println!("k {} {}", db.file_name(), hex::encode(k));
    }
}
