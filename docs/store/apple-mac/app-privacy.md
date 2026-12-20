# App Privacy

App Store Connect › Socinus Studio › **App Privacy**.

| Question | Answer |
|---|---|
| Privacy Policy URL | `https://studio.socinianism.com/privacy/` (also under App Information) |
| Do you or your third-party partners collect data from this app? | **No, we do not collect data from this app.** |

The product page then shows **Data Not Collected**.

## Apple's definitions

From [App privacy details on the App Store](https://developer.apple.com/app-store/app-privacy-details/):

- *"Collect" refers to transmitting data off the device in a way that allows you and/or your
  third-party partners to access it for a period longer than what is necessary to service the
  transmitted request in real time.*
- *Data that is processed only on device is not "collected" and does not need to be disclosed.*
- *"Third-party partners" refers to analytics tools, advertising networks, third-party SDKs, or other
  external vendors whose code you've added to your app.*

## Why "Data Not Collected" is true

Checked in the code of 1.0.0 (Store edition, Cargo feature `store`):

| What | Where it goes | Collected? |
|---|---|---|
| Notes, highlights, lists, reading progress, settings | the app's sandbox container | No: on device only |
| Sync | one file in a folder the user picks (iCloud Drive, Dropbox …), encrypted with the user's passphrase by default (AES-256-GCM, PBKDF2-SHA256, `src-tauri/src/sync/crypto.rs`); the passphrase is in the user's keychain | No: the developer has no access to the folder or the key |
| Backups | a file the user saves, with an optional password (`src-tauri/src/user/backup.rs`) | No |
| Module catalogue | HTTPS GETs to an exact host list, `www.crosswire.org` and `ebible.org`, on the user's click; no cookies, no referrer, no identifiers, user agent `SocinusStudio/<version>` (`src-tauri/src/modules/catalog/net.rs`) | No: public download servers, not operated by the developer and not partners whose code is in the app; nothing is kept beyond serving the request |
| Livestream (Live Studio) | camera, microphone, screen and text the user puts on air go over RTMP or RTMPS straight to the server the user configures, with the user's own stream key (`src-tauri/src/live/rtmp.rs`); no developer server in between, no platform SDK in the app | No: the user publishes to their own account; neither the developer nor a partner of the developer receives it |
| Stream keys, sync passphrase | macOS keychain (`src-tauri/src/live/keys.rs`, `src-tauri/src/sync/machine.rs`) | No: on device |
| AI access (MCP, off by default) | stdin/stdout of a local client the user sets up; no network listener (`src-tauri/src/mcp/`) | No: the app sends nothing off the device itself; what the client does falls under its own policy |
| Updates | the App Store only; the website edition's updater is not compiled into the Store edition (`src-tauri/src/commands/updates.rs`, `STORE_EDITION`) | No request at all |
| The web view | the content security policy allows connections only to the app itself (`connect-src 'self' ipc: …`, `src-tauri/tauri.conf.json`); no remote scripts, fonts or images | No |

There is no analytics, crash-reporting, advertising or attribution SDK in `package.json` or
`src-tauri/Cargo.toml`, no account and no server of the developer that the app talks to.

## User-initiated messages (no disclosure needed)

Three actions hand prepared text to another app; the user sends it, or not, each time:

- **Help › Report a Problem on GitHub…** opens the issue form in the default browser with the app
  version and the macOS version in the address, and puts a diagnostics block (redacted log lines) on
  the clipboard for the user to paste.
- **Crash report**: after a crash the app offers a `mailto:` message to `info@socinianism.com` in the
  user's mail app.
- **Errata**: a `mailto:` message to `errata@socinianism.com` about a passage in a work.

Nothing is transmitted by the app itself. If App Review counts these as collection, they meet all of
Apple's criteria for optional disclosure: not used for tracking or advertising, infrequent and not
part of the app's main function, optional, and provided by the user, whose name or address is shown
in the form or mail each time. The answer stays "Data Not Collected".

## Owner's note on the privacy policy

The policy says the app "goes online only for the update check and, when you ask for it, the module
catalogue and a livestream". The App Store edition has no update check; add one sentence to the
policy (for example: "The App Store and Microsoft Store editions do not check for updates; their
store updates them."). Guideline 5.1.1(i) also asks for a link to the privacy policy **inside the
app**; see [README.md](README.md#open-before-submitting).
