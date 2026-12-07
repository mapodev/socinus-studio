# Sozzini Studio

Bibel- und Werkstudium für macOS, Windows und Linux: Bibeltexte in vielen Ausgaben, Grundtext mit Strong und Morphologie, die Werke der Sozinianer in acht Sprachen, Wortstudium, Stellenführer, Notizen, PDF-Satz, automatische Präsentationen.

Plan: [`docs/PLAN.md`](docs/PLAN.md) · Lizenzen: [`LICENSING.md`](LICENSING.md)

## Entwickeln

Voraussetzungen: Node 20+, Rust (stable), Klartext-Datenbanken der Socinus-Bible-Pipeline (nicht öffentlich).

```bash
npm install
npm run pack -- --from <socinus-bible>/pipeline/out   # verschlüsselte Inhaltspakete + Schlüsselmaterial
npm run tauri dev
```

Ohne Inhaltspaket startet das Programm, zeigt aber keine Texte. Schlüsselmaterial (`src-tauri/src/keys/material.generated.rs`) und Inhaltspakete (`content/`) werden **nie** eingecheckt.
