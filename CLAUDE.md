# Sozzini Studio – Arbeitsregeln

Desktop-App (Tauri 2 + React 19 + TS), Plan: `docs/PLAN.md`. Alles auf Deutsch (UI-Texte DE/EN/PL).

## Aufbau
- Rust-Befehle: `src-tauri/src/commands/<bereich>.rs`, eintragen in `commands/mod.rs::handler()`.
- TS-Aufrufe nur über `src/ipc/api.ts` (kein `invoke` in Panels).
- Panels: `src/panels/<name>/`, eintragen in `src/panels/registry.tsx`; eigene CSS-Datei je Panel, im Panel importiert.
- UI-Texte: `addTexts({de,en,pl})` im eigenen Modul; Schlüssel `<bereich>.<name>`.
- Farben nur über CSS-Variablen `--c-*` (Paletten der Socinus Bible, `src/theme/colors.ts`), Schriften `--font-text/small/display/hebrew`.
- Verknüpfungsgruppen: `useLinks` (Stelle/Wort je Gruppe A/B/C), Panel-Kopf `PanelHeader`.

## Inhaltsschutz (nicht verhandelbar)
- Kein Befehl nimmt SQL entgegen; keiner liefert ganze Werke, Datenbanken oder unbegrenzte Mengen.
- Geschützt: `RNT1630` und alles aus `library.szdb`/`studio.szdb` (Werke, Fußnoten, Glossare). Frei: LUT1912, KJV, BSB, ELB1905, PLBG, LXX, Lexikon.
- Jeder Export geschützten Textes (Kopieren, Teilen, PDF, Folien, Notiz-Export) läuft über `src-tauri/src/guard/`.
- Nie einchecken: `src-tauri/src/keys/material.generated.rs`, `content/`, `*.szdb`, Klartext-DBs.

## Bauen und Prüfen
- Inhalte: `npm run pack -- --from <pipeline/out>` (neues Material) bzw. `--reuse`.
- In einem Worktree: `cp /Users/mapo/Projekte/sozzini-studio/src-tauri/src/keys/material.generated.rs src-tauri/src/keys/` und `export SOZZINI_CONTENT_DIR=/Users/mapo/Projekte/sozzini-studio/content`; `npm ci`.
- Prüfen: `npx tsc -p tsconfig.json --noEmit`, `npx vitest run`, `cd src-tauri && cargo test --lib`.
- Klartext-Quellen zum Nachsehen von Schemata: `/Users/mapo/Projekte/socinus-bible/.claude/worktrees/release-1.0.8/pipeline/out/*.db` (nur lesen).
- Vorbild-Logik der Mobil-App (nur lesen): `/Users/mapo/Projekte/socinus-bible/apps/mobile/src/`.

## Git
- Arbeitszweig `develop`; Features auf `feature/<name>`, oft committen **und pushen**. Keine GitHub-Actions.
- Commit-Ende: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
