//! The catalogue's network access (ADR 0007): HTTPS GETs to an exact host allow-list, redirects
//! followed by hand and re-checked, a byte cap per request, timeouts, no cookies, no referrer, no
//! identifiers. Everything above the one-request [`Fetch`] trait is tested with a mock; only
//! [`Http`] talks to the network.

use std::io::Write;
use std::time::Duration;

use reqwest::Url;

use crate::modules::{ModuleError, Result};

/// Hosts the catalogue may contact (exact names; no subdomains, no other ports).
pub const ALLOWED_HOSTS: &[&str] = &["www.crosswire.org", "ebible.org"];
/// Most redirects followed per request.
pub const MAX_REDIRECTS: usize = 5;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Longest pause between two reads.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest request in total (a large module over a slow line).
const TOTAL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// The user agent: product name and version, nothing about the machine or the user.
pub const USER_AGENT: &str = concat!("SocinusStudio/", env!("CARGO_PKG_VERSION"));

/// Progress of a download: bytes received, expected total if the server named one.
pub type ProgressFn<'a> = &'a mut dyn FnMut(u64, Option<u64>);

/// Outcome of one request.
#[derive(Debug, PartialEq)]
pub enum Hop {
    /// The body (bytes written).
    Done(u64),
    /// A redirect to this `Location` (absolute or relative); nothing was written.
    Redirect(String),
}

/// One HTTPS GET without following redirects. Must write at most `limit` bytes and fail with
/// `[module:too-large]` beyond it.
pub trait Fetch: Send + Sync {
    fn get(&self, url: &Url, limit: u64, out: &mut dyn Write, progress: ProgressFn<'_>) -> Result<Hop>;
}

/// The URL, if the catalogue may fetch it: `https`, an allowed host, default port, no user info.
pub fn allowed(url: &str) -> Result<Url> {
    let u = Url::parse(url).map_err(|_| ModuleError::new("blocked", "invalid address"))?;
    let host = u.host_str().unwrap_or_default().to_ascii_lowercase();
    let ok = u.scheme() == "https"
        && ALLOWED_HOSTS.contains(&host.as_str())
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none();
    if ok {
        Ok(u)
    } else {
        Err(ModuleError::new("blocked", format!("address not on the catalogue allow-list: {}", u.origin().ascii_serialization())))
    }
}

/// Fetches `url` into `out`, following up to [`MAX_REDIRECTS`] redirects that stay on the
/// allow-list. Returns the bytes written.
pub fn fetch(f: &dyn Fetch, url: &str, limit: u64, out: &mut dyn Write, progress: ProgressFn<'_>) -> Result<u64> {
    let mut current = allowed(url)?;
    for _ in 0..=MAX_REDIRECTS {
        match f.get(&current, limit, out, progress)? {
            Hop::Done(n) => return Ok(n),
            Hop::Redirect(location) => {
                let next = current.join(&location).map_err(|_| ModuleError::new("network", "invalid redirect"))?;
                current = allowed(next.as_str())?;
            }
        }
    }
    Err(ModuleError::new("network", "too many redirects"))
}

/// Copies chunks into `out` while counting against `limit` (shared by [`Http`] and test mocks).
pub fn write_capped(out: &mut dyn Write, written: &mut u64, chunk: &[u8], limit: u64) -> Result<()> {
    *written += chunk.len() as u64;
    if *written > limit {
        return Err(ModuleError::new("too-large", format!("download larger than {} MB", limit / (1024 * 1024))));
    }
    out.write_all(chunk)?;
    Ok(())
}

/// The real client (reqwest, rustls). Built per operation; keeps no cookies or connections.
pub struct Http {
    client: reqwest::Client,
}

impl Http {
    pub fn new() -> Result<Http> {
        // reqwest is built without a default crypto provider (as for the updater plugin).
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .referer(false)
            .user_agent(USER_AGENT)
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(READ_TIMEOUT)
            .timeout(TOTAL_TIMEOUT)
            .build()
            .map_err(|e| ModuleError::new("network", e.to_string()))?;
        Ok(Http { client })
    }
}

fn net_err(e: reqwest::Error) -> ModuleError {
    ModuleError::new("network", if e.is_timeout() { "the server did not answer in time".to_string() } else { e.to_string() })
}

impl Fetch for Http {
    fn get(&self, url: &Url, limit: u64, out: &mut dyn Write, progress: ProgressFn<'_>) -> Result<Hop> {
        tauri::async_runtime::block_on(async {
            let mut resp = self.client.get(url.clone()).send().await.map_err(net_err)?;
            let status = resp.status();
            if status.is_redirection() {
                let location = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                return Ok(Hop::Redirect(location));
            }
            if !status.is_success() {
                let code = if status.as_u16() == 404 { "not-found" } else { "network" };
                return Err(ModuleError::new(code, format!("server answered {status}")));
            }
            let total = resp.content_length();
            if total.is_some_and(|n| n > limit) {
                return Err(ModuleError::new("too-large", format!("download larger than {} MB", limit / (1024 * 1024))));
            }
            let mut written = 0u64;
            while let Some(chunk) = resp.chunk().await.map_err(net_err)? {
                write_capped(out, &mut written, &chunk, limit)?;
                progress(written, total);
            }
            Ok(Hop::Done(written))
        })
    }
}
