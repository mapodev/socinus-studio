//! The shop of the audiobooks (plan 1.0.0 AB5, §2.5 store policy notes, owner decision Q5/Q6).
//!
//! Rust alone decides per build whether the app links to the shop:
//! - Website builds (macOS, Windows, Linux) and the Microsoft Store edition (MSIX, Cargo feature
//!   `store` on Windows; Store Policies 10.8.1 allow it for non-game apps): [`ShopMode::Link`]. The
//!   catalogue shows "Shop" and, per edition not yet in the library, its product page; both open in
//!   the system browser. No prices anywhere.
//! - The Mac App Store edition (`store` on macOS; App Review Guidelines 3.1.1(a), 3.1.3):
//!   [`ShopMode::Hint`]: only the sentence "Audiobooks of Socinianism – more at socinianism.com",
//!   no link, no price, no "buy" (as the phone app outside the US storefront, ADR 0049 no. 7).
//!
//! The web view never names a URL: [`url_for`] builds it from the bundled catalogue (the shop, or
//! the product page of a catalogue edition by its id), so a script cannot make the app open any
//! other address. Debug builds started with `SOZZINI_NO_BROWSER=1` only log the address (QA runs).

use serde::Serialize;

use super::catalog::Catalog;

/// The shop of Socinianism (the phone app's `PAYHIP_SHOP_URL`).
pub const SHOP_URL: &str = "https://payhip.com/Socinianism";
/// Every product page starts so (the catalogue holds `b/<five letters or digits>`).
const PRODUCT_PREFIX: &str = "https://payhip.com/b/";

/// How the app points to the shop in this build.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ShopMode {
    /// "Shop" and the product pages open in the system browser.
    Link,
    /// Only the plain hint, without link, price or "buy".
    Hint,
}

/// The mode for a build: the Mac App Store edition hints, every other build links.
pub const fn mode_for(store: bool, macos: bool) -> ShopMode {
    if store && macos {
        ShopMode::Hint
    } else {
        ShopMode::Link
    }
}

/// The mode of this build (`cfg(all(feature = "store", target_os = "macos"))` → hint).
pub const MODE: ShopMode = mode_for(cfg!(feature = "store"), cfg!(target_os = "macos"));

/// The address for the shop (`edition` = `None`) or the product page of a catalogue edition
/// (`<work id>:<language>`); `None` for anything the catalogue does not hold.
pub fn url_for(catalog: &Catalog, edition: Option<&str>) -> Option<String> {
    let Some(id) = edition else { return Some(SHOP_URL.to_string()) };
    let e = catalog.edition(id)?;
    let url = format!("https://payhip.com/{}", e.edition.payhip_id);
    // The catalogue checks the ids when it loads; this keeps the address in the shop regardless.
    let code = url.strip_prefix(PRODUCT_PREFIX)?;
    (code.len() == 5 && code.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(url)
}

/// Why a shop link was refused (`[audiobook:shop]`: hint-only build or unknown edition).
pub const REFUSED: &str = "[audiobook:shop] this edition shows no shop links";

/// What to open, checked against the build and the catalogue: the URL, or why not.
pub fn target(mode: ShopMode, catalog: &Catalog, edition: Option<&str>) -> Result<String, &'static str> {
    if mode == ShopMode::Hint {
        return Err(REFUSED);
    }
    url_for(catalog, edition).ok_or(REFUSED)
}

/// Opens the shop or a product page in the system browser (link builds only).
pub fn open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, edition: Option<&str>) -> Result<(), String> {
    let url = target(MODE, Catalog::get(), edition).map_err(str::to_string)?;
    log::info!("audiobook shop: opening {url}");
    if cfg!(debug_assertions) && std::env::var_os("SOZZINI_NO_BROWSER").is_some_and(|v| v == "1") {
        log::info!("audiobook shop: not opened (SOZZINI_NO_BROWSER=1)");
        return Ok(());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_build_links_except_the_mac_app_store_edition() {
        // Website builds on macOS, Windows and Linux.
        assert_eq!(mode_for(false, true), ShopMode::Link);
        assert_eq!(mode_for(false, false), ShopMode::Link);
        // Microsoft Store edition (MSIX): the store feature on Windows.
        assert_eq!(mode_for(true, false), ShopMode::Link);
        // Mac App Store edition: the store feature on macOS.
        assert_eq!(mode_for(true, true), ShopMode::Hint);
    }

    #[cfg(all(feature = "store", target_os = "macos"))]
    #[test]
    fn this_build_is_the_mac_app_store_edition_and_only_hints() {
        assert_eq!(MODE, ShopMode::Hint);
        assert_eq!(target(MODE, Catalog::get(), None), Err(REFUSED));
        assert_eq!(target(MODE, Catalog::get(), Some("rakower-katechismus:de")), Err(REFUSED));
    }

    #[cfg(not(all(feature = "store", target_os = "macos")))]
    #[test]
    fn this_build_links_to_the_shop() {
        assert_eq!(MODE, ShopMode::Link);
        assert_eq!(target(MODE, Catalog::get(), None).as_deref(), Ok(SHOP_URL));
    }

    #[test]
    fn the_mode_reaches_the_ui_as_a_word() {
        assert_eq!(serde_json::to_value(ShopMode::Link).unwrap(), "link");
        assert_eq!(serde_json::to_value(ShopMode::Hint).unwrap(), "hint");
    }

    #[test]
    fn only_catalogue_addresses_are_opened() {
        let c = Catalog::get();
        assert_eq!(url_for(c, None).as_deref(), Some("https://payhip.com/Socinianism"));
        assert_eq!(url_for(c, Some("rakower-katechismus:de")).as_deref(), Some("https://payhip.com/b/mstL7"));
        // Every edition of the catalogue has its product page in the shop.
        for e in c.editions() {
            let url = url_for(c, Some(&e.id())).unwrap_or_default();
            assert!(url.starts_with(PRODUCT_PREFIX) && url.len() == PRODUCT_PREFIX.len() + 5, "{}: {url}", e.id());
        }
        // Anything else is refused: unknown editions, URLs, paths, ids with extra parts.
        for bad in ["", "rakower-katechismus", "rakower-katechismus:xx", "https://example.org", "b/mstL7", "rakower-katechismus:de/../x", "javascript:alert(1)"] {
            assert_eq!(url_for(c, Some(bad)), None, "{bad}");
            assert_eq!(target(ShopMode::Link, c, Some(bad)), Err(REFUSED), "{bad}");
        }
        assert_eq!(target(ShopMode::Hint, c, None), Err(REFUSED));
    }
}
