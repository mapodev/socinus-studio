/**
 * Encrypted needles for the package check on build machines without the plaintext pipeline output
 * (GitHub runners, docs/BUILD-INSTALLERS.md "GitHub Actions").
 *
 * `scripts/check-package.mjs` searches every bundle for text samples of the works and for the
 * content keys of the build. Locally it reads the samples from the plaintext `library.db` and the
 * keys from `key-probe`; a runner has neither. `scripts/release/ci-prepare.mjs` therefore writes
 * both into one file, encrypted with AES-256-GCM under a key derived from the key material
 * (`src-tauri/src/keys/material.generated.rs`), and uploads it next to the content package in the
 * private content repository. Whoever can open the file already holds the material, from which
 * key-probe derives the same keys, so the file adds no exposure beyond the material secret.
 *
 * File layout: "SSCN1\n" | 12-byte IV | 16-byte GCM tag | ciphertext of
 * {"buildId": "<hex>", "samples": ["<48 chars>", …], "keys": [{"label": "y", "hex": "<hex>"}, …]}.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('SSCN1\n', 'latin1');
const CONTEXT = 'socinus-studio/ci-needles/v1';

/** Length of a text sample (the same window check-package takes from the middle of a paragraph). */
export const SAMPLE_CHARS = 48;
/** Fewer samples or keys than this make the check meaningless: refuse such a file. */
export const MIN_SAMPLES = 100;
export const MIN_KEYS = 2;

/** BUILD_ID of a material.generated.rs (text or Buffer), or null. */
export function materialBuildId(material) {
  return /BUILD_ID: &str = "([0-9a-f]+)";/.exec(material.toString('utf8'))?.[1] ?? null;
}

/** AES key of the needles file: HMAC-SHA256 over a fixed context, keyed with the material bytes. */
export function needlesKey(material) {
  return createHmac('sha256', Buffer.from(material)).update(CONTEXT).digest();
}

/** The middle SAMPLE_CHARS characters of each paragraph longer than 160 characters. */
export function sampleNeedles(paragraphs) {
  return paragraphs
    .filter((t) => t.length > 160)
    .map((t) => {
      const mid = Math.floor(t.length / 2);
      return t.slice(mid - SAMPLE_CHARS / 2, mid + SAMPLE_CHARS / 2);
    });
}

/** key-probe output ("y <hex>", "k <file> <hex>") as [{label, hex}]. */
export function parseKeyProbe(output) {
  return output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(' ');
      const hex = parts.pop();
      if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('key-probe printed an unexpected line');
      return { label: parts.join(' '), hex };
    });
}

function validate(payload) {
  if (!/^[0-9a-f]{32}$/.test(payload.buildId ?? '')) throw new Error('needles: no build id');
  if (!Array.isArray(payload.samples) || payload.samples.length < MIN_SAMPLES) throw new Error(`needles: fewer than ${MIN_SAMPLES} text samples`);
  if (!Array.isArray(payload.keys) || payload.keys.length < MIN_KEYS) throw new Error(`needles: fewer than ${MIN_KEYS} keys`);
  for (const k of payload.keys) if (!/^[0-9a-f]{64}$/.test(k.hex ?? '')) throw new Error('needles: malformed key');
}

/** Encrypts `payload` ({buildId, samples, keys}) for the given material. */
export function sealNeedles(payload, material) {
  validate(payload);
  if (payload.buildId !== materialBuildId(material)) throw new Error('needles: build id differs from the key material');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', needlesKey(material), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

/** Decrypts a needles file with the given material; throws on a wrong material or build id. */
export function openNeedles(file, material) {
  const buf = Buffer.from(file);
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('needles: not a needles file');
  const iv = buf.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = buf.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const decipher = createDecipheriv('aes-256-gcm', needlesKey(material), iv);
  decipher.setAuthTag(tag);
  let payload;
  try {
    payload = JSON.parse(Buffer.concat([decipher.update(buf.subarray(MAGIC.length + 28)), decipher.final()]).toString('utf8'));
  } catch {
    throw new Error('needles: cannot decrypt with this key material');
  }
  validate(payload);
  if (payload.buildId !== materialBuildId(material)) throw new Error('needles: build id differs from the key material');
  return payload;
}
