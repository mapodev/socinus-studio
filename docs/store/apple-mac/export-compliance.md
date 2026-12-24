# Export compliance (encryption)

App Store Connect asks for every build until `ITSAppUsesNonExemptEncryption` is in the Info.plist
([`STORES.md` › Export compliance](../../STORES.md#export-compliance)). Answer it for the first build
as below.

## What the app encrypts

All of it with standard, published algorithms in the app's own code, not with the encryption of macOS:

| Use | Algorithm and library | Purpose |
|---|---|---|
| Content packages in the bundle | SQLCipher (AES-256, HMAC, PBKDF2) through `rusqlite` with vendored OpenSSL | copy protection of the translated works |
| Backups with a password, sync files | AES-256-GCM with PBKDF2-HMAC-SHA256 (`aes-gcm`, `sync/crypto.rs`, `user/backup.rs`) | confidentiality of the user's own data |
| Module downloads, RTMPS streams | TLS through `rustls` with `ring`; certificates checked against the system trust store | transport security |

No proprietary or non-standard algorithm is used.

## Answers

| Question | Answer |
|---|---|
| What type of encryption algorithms does your app implement? | **Standard encryption algorithms instead of, or in addition to, using or accessing the encryption within Apple's operating system** |
| Is your app going to be available on the App Store in France? | **Owner decides** (see below) |

Apple's documentation for this case
([Export compliance documentation for encryption](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption)):
an "industry standard algorithm, not provided within the Apple operating system" needs **the French
encryption declaration**, which is "only required if you're distributing your app on the App Store
in France". No CCATS is needed (that is for proprietary algorithms).

## France: the owner's choice

- **Available in France**: upload the French declaration of a cryptology means (ANSSI). The app
  provides confidentiality (backups, sync), so a declaration is needed. App Store Connect then shows
  an export compliance code; put it into `src-tauri/Info.plist` as `ITSEncryptionExportComplianceCode`
  along with `ITSAppUsesNonExemptEncryption` = `YES`, so later builds skip the questions.
- **Not in France for now**: in Pricing and Availability leave France out. App Store Connect then asks
  for no document. Add `ITSAppUsesNonExemptEncryption` to the Info.plist only after App Store Connect
  has accepted the answer, with the value it implies; Apple's guidance on YES or NO for this case is
  not explicit.

The library has French translations, so leaving France out loses readers. The declaration is free.

## United States (EAR)

The program code, including every use of encryption, is published on GitHub under the AGPL. Software
built from publicly available source code with standard cryptography is not subject to the EAR
(15 CFR 734.3(b)(3), 742.15(b)); no BIS notification or classification request is needed for it.
Apple's own wording: if the app uses only exempt encryption, "you might alternatively be required to
submit a year-end self-classification report"
([Complying with encryption export regulations](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations)).
The owner confirms this reading once against the current EAR before the first submission; this file
is not legal advice.
