# Handoff: 0.4.2 (state 2026-12-16)

`develop` carries the complete 0.4.2 work (version set in `381c300`, CHANGELOG section `[0.4.2]` is a draft).
Nothing is released: no tag, no release build, no merge to `main`. Work continues on another machine.

## What landed overnight (squashed on develop)

- `d6a245f` test environment: Node 25 localStorage vs happy-dom, rustc 1.100 `ptr::eq`, non-German OS locale.
- `932b5f7` slide builder, present menu, sync settings texts leave the start chunk.
- `d7dce61` Live Studio audit (15 findings): bounded stop/start, frame-clock race, visible push errors, final give-up on rejected keys, leaks, translated errors, confirm on close while live, unpublish on quit, error boundaries, a11y.
- `3bc256d` content databases open lazily; page cache for the attached `open.sqlite`.
- `d18b007` trimmed dockview stylesheet, backup model on demand, `--font-mono`, translated module errors.
- `c30ccd6`, `4f8a9e1`, `678318c` user data / sync / backup audit round 3: held quit saves (second ⌘Q, update restart), unreadable state files kept, failed sync writes fail the cycle, durable restore/snapshots/sync versions, damaged `autobackup.json` kept and shown, restore no longer reports failure after user data was applied.

Measured: start JS 2,003,562 → 1,895,604 B; start CSS 260.5 → 170.8 KB; backend "cold open" 7.9 → 1.5 ms; content store open 25 → 11 ms. Whole cold start (dev mode) showed no reliable difference under machine load.

Checks at handoff: `tsc` clean, vitest 277/277 files green, `cargo test --lib` 1222 passed. Timing tests (`budget::*`, `query.test.ts` "stays fast") fail only under load average 30+; alone they pass.

## Owner decisions needed

1. Prefixes (praefix) clickable?
2. Uncertain word links (< 50 %) clickable? Currently yes, dotted underline (`fd83951`).
3. Stegmann in `history.json`?
4. Content in the update package? The extended atlas map (`a282a53`) depends on it (needs new open-data and content-pack build; not in the changelog).
5. `user.db` with `synchronous=NORMAL` instead of `FULL` (one fsync less per write; last transaction can be lost on power failure)?
6. `cipher_page_size` 16 KB for `.szdb` packs (est. 10–25 % faster search; needs repack and a new build ID)?
7. Live Studio on Linux and macOS < 14: keep the menu item active (window explains it, current state) or grey it out?
8. Review the `[0.4.2]` CHANGELOG draft; set the date at release.

## Before release (manual, on a real build)

- Live Studio hand tests from `docs/livestream/TESTING.md`: real YouTube stream with own key, TCC prompts in the signed build, confirm on close, unpublish on quit.
- Closing a single workspace window (⌘W) within 0.5 s of typing: check that the last edit is kept (pagehide/beforeunload on native close was not verifiable without a build).
- Restore from full backup with slides on a nearly full disk (no automated test, `restore()` needs an AppHandle).

## Not started / candidates

- Livestream packages W4–W11 (scenes, run sheet, studio mode, mixer, screen capture, multistream UI, 9:16 dual output, recording). 0.4.2 contains W0–W3.
- Performance: prefetch first chapter and window state before React mounts; load UI texts per language (≈ 476 KB of start JS are en/pl/de text blocks); separate read connection for `user.db` (+ `prepare_cached`, one tag query); `--prod` mode for the cold-start budget so bundle savings become measurable.
- After a damaged `autobackup.json`, re-enabling backup can wait up to an hour for the first interval backup (existing retry throttle).
