/** Typen der Alias-Tabellen (getrennt, damit `aliases.*.ts` reine Daten bleiben). */

/** Eine Buchnamen-Schreibweise ohne Ordinalzahl. */
export interface AliasEntry {
  /** Schreibweise ohne Ordinalzahl, z. B. „Korinther" oder „Joh". */
  readonly stem: string;
  /** Buchnummer, wenn keine Ordinalzahl davorsteht. */
  readonly plain?: number;
  /** Buchnummer je Ordinalzahl davor, z. B. `{ 1: 46, 2: 47 }`. */
  readonly ordinals?: Readonly<Record<number, number>>;
}
