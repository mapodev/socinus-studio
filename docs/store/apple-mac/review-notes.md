# App Review information

App Store Connect › the macOS version › **App Review Information**. The notes go in English (App
Review works in English); [`check-listing.mjs`](check-listing.mjs) checks the 4,000-character limit.

| Field | Value |
|---|---|
| Sign-in required | **No** (the app has no account and no login) |
| Contact information | the owner's name, phone and e-mail (filled in App Store Connect, not here) |
| Attachment | none needed; a short screen recording of the Live Studio may be added if App Review asks |

Check before pasting: the menu paths below match the build that is submitted (Tools › Live Studio…,
Settings › Sync, File › Restore Backup…, Library › Audiobooks, Tools › AI Access (MCP)).

## Notes

```text
Socinus Studio is a Bible study app with a library of historical theological works (Socinian authors of the 16th and 17th centuries, translated). There is no account, no login and no in-app purchase: every feature can be reviewed without signing in. The Bible editions and the library are inside the app bundle and work offline.

WHERE TO START
- The app opens with the Bible reader. The column on the right shows passages from the works about the selected verse.
- Cmd-K searches passages, works and commands. Window > Open Panel lists every panel.

FILES AND FOLDERS (APP SANDBOX)
The app reads and writes its container and only the files and folders the user picks:
- Imports (Bible modules, documents, audiobooks, pictures and videos for the Live Studio, backups) and exports (PDF, Markdown, slides, backups) use the standard open and save panels or drag and drop.
- Folders the user picks once and the app keeps (the sync folder in Settings > Sync, the Markdown folder for notes, the folder for automatic backups, the Live Studio recording folder) are stored as security-scoped bookmarks, so they still work after a restart. If one has moved or is gone, a notice at the top of the window asks the user to choose it again.
- The default recording folder is ~/Movies/Socinus Studio (assets.movies.read-write).
- The data of the website edition of the app is not read. Users move it with File > Restore Backup... or with sync.

LIVE STUDIO: CAMERA, MICROPHONE, SCREEN
Tools > Live Studio... opens a second window for streaming a church service or a Bible study. When it opens, it shows the camera picture and a microphone level meter, so macOS asks once for camera and microphone access. Nothing leaves the Mac until the user presses "Go live"; recording is to a local file. If access is declined, the Live Studio still works with a test picture. Screen or window capture starts only when the user adds a screen source; macOS then asks for Screen & System Audio Recording and shows its own picker. Camera, microphone and screen are used nowhere else.

To try it without a streaming account: open the Live Studio, choose "No camera (test picture)" in the Cameras dock, type John 3:16 in the Bible dock, press Return, then "Show". The verse appears in the program picture. "Start recording" (Recording dock) writes an MP4 file to ~/Movies/Socinus Studio.

AUDIOBOOKS
Library > Audiobooks plays audio files the user imports. The catalogue only says that audiobooks of Socinianism exist at socinianism.com: no link, price or purchase.

STREAMING AND STREAM KEYS
Going live needs a destination with a server URL and a stream key from the user's own account at YouTube, Twitch, Facebook or another RTMP or RTMPS service. The app connects directly to that server; there is no server of ours in between. Each stream key is stored in the macOS keychain, one item per destination. It is read only when going live and is never shown or exported. The sync passphrase is kept in the keychain the same way.

NETWORK
The app goes online only when the user asks: the module catalogue (public Bible modules from www.crosswire.org and ebible.org), links that open in the default browser, and a livestream. There is no in-app browser, no analytics, no advertising and no tracking. Updates come from the App Store only; the website edition's own updater is not part of this build.

OPTIONAL AI ACCESS (OFF BY DEFAULT)
Tools > AI Access (MCP) can let a local AI client (for example Claude Desktop) read the Bible and the library through the Model Context Protocol. The client starts the same binary with --mcp, which runs in the same sandbox and container and talks over stdin and stdout. Nothing listens on a network port. The app contains no generative AI: its Answer panel shows verbatim excerpts with their sources.

CONTENT
The Bible editions are in the public domain. The translations of the works are by the developer and may be read in full in the app; copying and export are limited per action.
```
