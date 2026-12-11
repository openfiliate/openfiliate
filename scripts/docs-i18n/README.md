# Docs translations

The docs articles (`packages/core/src/docs-catalog.ts`, `docs-guides-split.ts` and the files they import) are translated
into the 9 other languages in the generated `packages/core/src/docs-locales/bodies/<lang>.ts`. Never edit those generated
files by hand: `merge.py` rewrites them from the work files, and `tests/docs-i18n-sync.test.ts` fails on any hand edit.
After changing the English text of any article:

1. Export the English:
   `npx tsx scripts/docs-i18n/export-en.mts core scripts/docs-i18n/work/core-en.json` and
   `npx tsx scripts/docs-i18n/export-en.mts split scripts/docs-i18n/work/en.json`
2. Translate the new or changed text into `scripts/docs-i18n/work/core-<lang>.json` and `work/<lang>.json`
   (de, fr, es, pt-BR, ja, ko, zh-CN, zh-TW, ar) with the same structure. Keep code in backticks, URLs, `{{tokens}}` and
   `guide:` link targets unchanged.
3. `python3 scripts/docs-i18n/validate.py scripts/docs-i18n/work/<file>.json` until it prints OK.
4. `python3 scripts/docs-i18n/merge.py` regenerates the bodies, `split-section-overlays.ts` and `manifest.json`.
   It writes nothing if any work file is missing or does not validate (it used to drop the whole language instead).
5. `npx vitest run tests/docs-i18n-sync.test.ts`.

`manifest.json` (committed) records, per article part, a hash of the English each translation was made from and a hash of
each generated bodies file. The test fails when the English changed after the last merge, when a section's English changed
but its translation did not ("stale"), when a language is missing a section, or when a bodies file was edited by hand.
If an English edit needs no change in the other languages (a typo fix), run `merge.py --accept-stale`.

`work/` is not committed; regenerate it from step 1 (the previous translations come from the generated bodies).
