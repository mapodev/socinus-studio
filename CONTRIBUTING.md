# Contributing to Socinus Studio

Thank you for your interest! Socinus Studio is a free, open-source desktop app for studying the Bible together with the works of the Socinian (Polish Brethren) tradition.

## Before you start
- Please read the [Code of Conduct](CODE_OF_CONDUCT.md).
- Contributions are accepted under the [Contributor License Agreement](CLA.md): write “I agree to CLA.md.” in your pull request.
- The program code is AGPL-3.0-or-later. The **content** (translations, databases) is *not* open source and is not part of this repository — see [LICENSING.md](LICENSING.md).

## Development setup
Requirements: Node.js 20+, Rust (stable), platform prerequisites of [Tauri 2](https://tauri.app/start/prerequisites/).

```bash
npm ci
sh scripts/install-hooks.sh
npm run tauri dev
```

Without a content package the app starts but shows no texts. Content packages are built only by the maintainers.

## Guidelines
- Code, comments and commit messages in English; UI strings in German, English and Polish.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `build:`).
- Run `npx tsc -p tsconfig.json --noEmit`, `npx vitest run` and `cargo test --lib` (in `src-tauri/`) before submitting.
- Keep the app simple: every feature should be usable without reading a manual.

## Branching model
- `develop` is the default branch and always builds. Maintainer work lands there directly (one squashed commit per feature).
- `main` only contains released versions. A release is a single pull request `develop → main`, approved by the maintainer and tagged `vX.Y.Z`.
- External contributors: fork, branch from `develop`, open a pull request against `develop`. Keep pull requests small and focused.

## Reporting bugs and ideas
Use the issue templates. For security issues see [SECURITY.md](SECURITY.md).
