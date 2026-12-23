# Socinus Studio — working rules (for humans and coding agents)

Desktop app (Tauri 2 + React 19 + TypeScript, Rust core). Plan: `docs/PLAN.md`. International project: **code, comments, docs and commit messages in English**; UI texts in DE/EN/PL. Product name: **Socinus Studio** in every language. Current version line: **1.0.x** (SemVer; 1.0.0 is the first stable release).

## Layout
- Rust commands: `src-tauri/src/commands/<area>.rs`, registered in `commands/mod.rs::handler()`.
- TS calls only through `src/ipc/api.ts` (no `invoke` in panels).
- Panels: `src/panels/<name>/`, registered in `src/panels/registry.tsx`; one CSS file per panel, imported by the panel.
- UI texts: `addTexts({de,en,pl})` in the owning module; keys `<area>.<name>`.
- Colors only via CSS variables `--c-*` (palettes of Socinus Bible, `src/theme/colors.ts`); fonts `--font-text/small/display/hebrew/mono`.
- Link groups: `useLinks` (passage/word per group A/B/C), panel header `PanelHeader`.

## Content protection (non-negotiable)
- No command accepts SQL; none returns whole works, databases or unbounded amounts.
- Protected: only the works, footnotes and glossaries from `library.szdb`/`studio.szdb`. Free: `RNT1630` (owner decision 2026-12-14, `docs/adr/0010-rnt1630-free.md`; it still lives in encrypted `library.szdb`, but outside the guard), LUT1912, KJV, BSB, ELB1905, PLBG, LXX, lexicon, and the public-domain editions of the optional `bibles.szdb` (`content/editions.rs`; build with `npm run pack -- … --website <website checkout>`).
- Every export of protected text (copy, share, PDF, slides, note export) goes through `src-tauri/src/guard/`. Export rule v2 (`docs/adr/0001-export-rule-v2.md`): many quotes per document, but per action at most 40 chapters/sections, 30,000 characters and 25 % of any work; rate limit per hour and day.
- Never commit: `src-tauri/src/keys/material.generated.rs`, `content/`, `*.szdb`, plaintext databases (`scripts/check-repo.mjs` enforces this as pre-commit hook; run `sh scripts/install-hooks.sh` once).

## Build and check
- Content: `npm run pack -- --from <pipeline/out> --previous <content of the last release> --previous-material <its material.rs>` (fresh key material) or `--reuse`. `--previous` keeps the ids of works and paragraphs that the users' notes and highlights point to (`docs/adr/0014-stable-content-ids.md`); never derive reading order from ids.
- In a worktree: copy `src-tauri/src/keys/material.generated.rs` from the main checkout and `export SOZZINI_CONTENT_DIR=<main checkout>/content`; `npm ci`.
- Checks: `npx tsc -p tsconfig.json --noEmit`, `npx vitest run`, `cd src-tauri && cargo test --lib`.

## Git
- `main` = released versions (tags `vX.Y.Z`), `develop` = integration branch. Work happens on short-lived local branches; each feature lands on `develop` as **one squashed commit** in Conventional Commits style (`feat(reader): …`, `fix(search): …`, `docs: …`). Remote feature branches are deleted after merge. No pull requests needed for internal work. GitHub Actions only for the release build (`.github/workflows/release.yml`: manual or tag `v*`, never on pull requests, always a draft; steps in `docs/RELEASING.md`); no other workflows. Installers are never built locally except in an emergency.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
