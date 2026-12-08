/** Loads the bundled fonts before measuring and drawing (canvas does not wait for them). */
const FACES: readonly [weight: number, family: string, sample: string][] = [
  [600, 'Inter Display', 'Aa1⁰¹²αβ…„“'],
  [400, 'Inter Text', 'Aa1αβ…„“'],
  [600, 'Inter Text', 'Aa1αβ…„“'],
  [400, 'Inter Small', 'Aa1'],
  [500, 'Inter Small', 'Aa1'],
  [500, 'Noto Sans Hebrew', 'אבגדה'],
];

let loading: Promise<void> | null = null;

export function ensureFonts(): Promise<void> {
  loading ??= Promise.all(FACES.map(([weight, family, sample]) => document.fonts.load(`${weight} 32px "${family}"`, sample))).then(
    () => document.fonts.ready.then(() => undefined),
  );
  return loading;
}
