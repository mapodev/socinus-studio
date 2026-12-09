// Types of make-latest-json.mjs for its unit test (src/app/updates/latestJson.test.ts).
export const REPO: string;
export const PLATFORMS: readonly { key: string; file: (version: string) => string; required: boolean }[];
export function assetUrl(version: string, file: string): string;
export function changelogNotes(changelog: string, version: string): string;
export function signedVersion(sig: string): string | null;
export interface LatestJson {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { signature: string; url: string }>;
}
export function buildManifest(o: { version: string; notes: string; pubDate: string; signature: (file: string) => string | null }): {
  manifest: LatestJson;
  missing: string[];
};
