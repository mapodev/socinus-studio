/**
 * Who takes files dropped onto the window. A panel that reads dropped files itself (the reference
 * auditor while it is visible) claims them here; `ModuleDrop` routes only the rest (personal books,
 * modules, study packs). One drop is thus handled once, whatever order the listeners run in.
 */

/** Returns the paths among `paths` the claimant takes (and handles). */
export type DropClaim = (paths: string[]) => string[];

const claims = new Set<DropClaim>();

/** Registers a claim; returns the function that removes it. */
export function claimDrops(claim: DropClaim): () => void {
  claims.add(claim);
  return () => {
    claims.delete(claim);
  };
}

/** The dropped paths no claimant took (claimants handle theirs). */
export function unclaimed(paths: string[]): string[] {
  let rest = paths;
  for (const claim of claims) {
    if (rest.length === 0) break;
    const taken = new Set(claim(rest));
    rest = rest.filter((p) => !taken.has(p));
  }
  return rest;
}
