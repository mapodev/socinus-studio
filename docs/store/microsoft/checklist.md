# First Microsoft Store submission — checklist

Product **9NQPBBV17BPN**, package identity **MarcinPoholski.SocinusStudio**, version **1.0.0**. The
steps follow the order of the submission page in Partner Center (Apps and games › Socinus Studio ›
Start your submission). The release side of the work is in [`docs/RELEASING.md`](../../RELEASING.md)
§8, the package in [`docs/BUILD-INSTALLERS.md`](../../BUILD-INSTALLERS.md#microsoft-store-package-msix).

## Deadline

- [ ] **Submit before about 2027-03-10.** Partner Center releases a reserved name that has not been
      used in a submission within three months of the reservation. Once a submission is in, the
      reservation holds.

## 0. Before Partner Center

- [ ] The release workflow built **1.0.0** (tag `v1.0.0`): the draft or the release has
      `Socinus-Studio-1.0.0-Windows-x64.msix` and `SHA256SUMS`.
- [ ] Only a 1.0.0 (or later) package can be submitted: the package version is `X.Y.Z.0`, and Partner
      Center refuses a first part of 0, so no 0.x package can go in.
- [ ] Download the `.msix` and check its line in `SHA256SUMS`. Upload exactly this file, never a
      test-signed copy. It is unsigned; Partner Center signs it after certification.
- [ ] On a Windows PC, with the package installed test-signed (`scripts/release/smoke-msix.ps1` does it
      the same way as the release runner): open **Tools › Live Studio…**, choose a real camera and
      microphone, and check that both deliver a picture and a level. The first use asks for camera
      and microphone access; afterwards Settings › Privacy & security › Camera and Microphone list
      **Socinus Studio** with its own switch (the manifest declares the `webcam` and `microphone`
      device capabilities, [`STORES.md`](../../STORES.md#microsoft-store-edition)). Turn the camera
      switch off once and check that the Live Studio says that access was denied.
      Remove the test package afterwards.
- [ ] Optional, recommended: update https://studio.socinianism.com/privacy/ for the Store edition. It
      says the app checks GitHub for updates (§3.2) and keeps its data in `%APPDATA%` (§3.1); the Store
      edition has no updater (the Store updates it) and keeps its data in the package's private
      AppData folder. One sentence each is enough ("In the Microsoft Store edition …").

## 1. Pricing and availability

- [ ] **Markets:** all markets (the default). The app is free, needs no account and works offline;
      its interface is English, German and Polish, and the library has works in eight languages.
      Narrow the list only if a market must be left out on purpose.
- [ ] **Discoverability:** Public audience, "Make this product available and discoverable in the
      Store".
- [ ] **Schedule:** "Release my product as soon as it passes certification", unless the release must
      wait for the Mac App Store or the website; then set the publish hold under
      [Submission options](#7-submission-options) instead.
- [ ] **Pricing:** base price **Free**. No free trial, no sale pricing.

## 2. Properties

- [ ] **Category:** Books + reference, subcategory **Reference**.
      Why: Socinus Studio is a Bible reader with original-language texts, lexica, indexes, dossiers and
      a library of works, which is what that category holds (Bible apps sit there). **Secondary
      category:** Education › **Study aids** (word study, reading plans, memory verses, vocabulary
      trainer, quiz). If Partner Center offers only one category, keep Books + reference.
- [ ] **Privacy policy URL:** `https://studio.socinianism.com/privacy/`
- [ ] **Website:** `https://studio.socinianism.com`
- [ ] **Support contact info:** `https://studio.socinianism.com/support/` (the page names the e-mail
      address, the GitHub issues and the forum; no address is invented here).
- [ ] **Does this product access, collect or transmit personal information?** **Yes.** The app has no
      account and no telemetry, but it transmits what the user chooses to: in the Live Studio the
      camera, microphone, screen and stream key go to the platform the user picks, and the module
      catalogue and opened links reach other servers (which see the IP address). The privacy page
      describes all of this. Microsoft may set Yes by itself from the package's capabilities anyway.
- [ ] **Product declarations:**
      - "This app allows users to make purchases, but does not use the Microsoft Store commerce
        system": **off** (no purchases).
      - "This app depends on non-Microsoft drivers or NT services": **off**.
      - "This app has been tested to meet accessibility guidelines": **off**, unless it was tested
        against Microsoft's accessibility checklist.
      - "Customers can install this app to alternate drives or removable storage": **on** (default).
      - "Windows can include this app's data in automatic backups to OneDrive": **on** (default).
      - Xbox, Windows Mixed Reality and similar declarations: off.
- [ ] **System requirements** (hardware checkboxes):
      - Minimum: Keyboard, Mouse; Processor architecture x64. Leave memory, DirectX and video memory
        unset.
      - Recommended: Camera, Microphone (for the Live Studio only; setting them as minimum would warn
        every customer without a webcam).
      - The text lines of "Additional system requirements" are in the Supplemental fields of each
        listing file (Windows 10 version 1809 or later, x64, WebView2, about 1 GB of disk; camera,
        microphone, internet and a second screen as optional extras).

## 3. Age ratings

- [ ] Run the IARC questionnaire with the answers in [`iarc.md`](iarc.md). Decide the two marked
      questions ("Users interact", and personal information with third parties if it is asked).
- [ ] Expected result: the lowest rating everywhere (IARC 3+, PEGI 3, USK 0, ESRB Everyone).

## 4. Packages

Upload the package before filling in the listings: Partner Center creates the listing languages from
the languages the package declares (`en-us`, `de-de`, `pl-pl`).

- [ ] Upload `Socinus-Studio-1.0.0-Windows-x64.msix`. Partner Center shows: version **1.0.0.0**, x64,
      identity `MarcinPoholski.SocinusStudio`, minimum OS 10.0.17763.0. A mismatch of name or publisher
      means the wrong file.
- [ ] **Device families:** Windows 10/11 **Desktop** only. Leave Xbox, Holographic and Team unchecked.
- [ ] Leave "Let Microsoft decide whether to make this app available to future device families"
      checked (default) or uncheck it; it does not matter for a desktop app.

## 5. Store listings

For each of English (United States), German (Germany) and Polish (Poland):

- [ ] Paste the fields from the listing file: [`listing.en.md`](listing.en.md),
      [`listing.de.md`](listing.de.md), [`listing.pl.md`](listing.pl.md). Each field there has the
      Partner Center field name as its heading.
- [ ] **Description:** the "Description" block. **Short description:** the block of that name.
      **What's new in this version:** leave **empty** on this first submission (Microsoft's
      guidance); the text in the file is for the first update.
- [ ] **Product features:** the 20 lines, one per box, without bullets.
- [ ] **Screenshots** (Desktop): the eight PNGs of `screenshots/<lang>/` in their file order, each with
      its caption from the Screenshots block. All are 1920 × 1080. If a language folder is missing,
      use the English set for that language.
- [ ] **Store logos:** upload [`app-tile-icon-300x300.png`](app-tile-icon-300x300.png) as the
      "1:1 App tile icon (300 × 300)" (made from `src-tauri/icons/icon.png`, transparent corners). Leave
      the other optional logos empty; the Store then uses the package's tiles.
- [ ] **Supplemental fields:** short title, sort title, the additional system requirements; voice title
      empty.
- [ ] **Keywords:** the seven lines of the Keywords block.
- [ ] **Copyright and trademark info**, **Additional license terms** (the single LICENSING.md URL) and
      **Developed by** (`mapodev`) from the "Additional information" part.
- [ ] Do not add other listing languages for now. Add one later only with real translations; every
      language without a listing shows the English listing.

## 6. Other pages

- [ ] Nothing else is needed for a free desktop app: no add-ons, no Xbox settings, no
      "Store listing for Xbox", no trailer (a trailer can be added in a later update).

## 7. Submission options

- [ ] **Publishing hold:** "Publish this submission as soon as it passes certification" or, to time it
      with the Mac App Store and the website, "Don't publish this submission until I select Publish
      now"; after certification, **Publish now** on the certification status page releases it.
- [ ] **Notes for certification** (paste):

```text
Socinus Studio is a desktop Bible study app (Tauri 2: Rust with Microsoft Edge WebView2). No account, sign-in or test credentials are needed, and nothing is sold in the app (the audiobook catalogue links to the publisher's website shop, which opens in the browser).

All content (Bible editions, Greek and Hebrew texts, lexica and the library of translated works) is inside the package; the app works fully offline. Internet is used only when the user asks for it: the optional module catalogue, links that open in the default browser, and livestreams.

Quick test: start the app; a Bible chapter opens in the reader. Ctrl+K and type "John 3:16" to jump to a passage. The menus Library (the Socinian works), Study (word study, search, ask a question) and Tools (notes, slides, Live Studio) open the other panels.

Live Studio (Tools > Live Studio...): streams to YouTube, Twitch and other RTMP(S) services with the user's own stream key. Camera and microphone are optional; with no camera, choose "No camera (test picture)" in the camera list. Starting a stream needs a stream key of the tester's own channel; recording to an MP4 file (Recording dock, "Start recording") works without one. Audiobooks (Library > Audiobooks, Library > Import Audiobooks...) play any audio file the tester picks.

AI access (Settings > AI access (MCP)) is off by default. When turned on, MCP clients such as Claude Desktop start the app with the command "socinus-studio.exe --mcp" (an app execution alias); it serves Bible and study tools on stdin/stdout and opens no network port. Tools that change the user's notes are off unless the user turns them on in the same settings page.

The protocol socinusstudio:// opens a passage in the app; .sstudy files are study packs made in the app.
```

- [ ] **Restricted capabilities** (`runFullTrust`), the reason (paste):

```text
Socinus Studio is a Win32 desktop application (Rust with Microsoft Edge WebView2) packaged as MSIX. It needs runFullTrust to run as a desktop process: it reads and writes its encrypted content databases and the user's notes in its data folder, opens files the user picks (imports, backups, study packs), registers its socinusstudio:// protocol, the .sstudy file type and the socinus-studio.exe alias for the optional local MCP server, and captures camera, microphone and screen for the Live Studio when the user asks.
```

## 8. Submit

- [ ] **Submit to the Store.** Certification usually takes up to three business days. Watch the
      submission status and the e-mail for questions from the certification team.
- [ ] After publishing: install from the Store on a clean Windows PC, start it, open a chapter, a work
      and the Live Studio, and check that Help › Check for Updates… says that the Microsoft Store
      updates the app.
- [ ] Later updates: a higher package version each time (`1.0.1.0`, …), the `.msix` of that release,
      and the "What's new" text from the listing files.
