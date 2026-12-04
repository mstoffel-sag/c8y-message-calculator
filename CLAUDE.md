# Working in this repo

One webapp over one engine, turning a fleet description into **Cumulocity messages per calendar
month**, mapped onto the nine counters of the `[CTC] Sales Configurator`. [CONCEPT.md](CONCEPT.md)
is the design document and the argument for every decision in here; read the section it names before
changing behaviour it describes.

- **`src/ui`** — the app: preact, draws its own frame, needs no backend.
- **`lib/`** — everything that decides a number, framework-free.

There was a second app, an Angular 21 Web SDK build in `src/c8y`; it was **removed on 2026-12-04**
(git history has it). Do not bring back anything that existed only for it. `lib/` stays
framework-free anyway: that guard is cheap and keeps a port possible.

## The one hard constraint

> "We should not show real prices only metrics."

The Configurator's price list, cost columns, margins, approval thresholds, minimum commitments and
the DataHub uplift percentage are internal sales material. They must not appear in the bundle, the
generated workbook, or the docs. The tool produces **quantities**; the workbook multiplies them by a
price column that ships **empty**, so a commitment exists in the file and never in the tool.

Tests enforce it: they grep the rendered UI and the workbook XML for `€|EUR|USD|$\d`, `1.33|33 %`,
`160,?000|60,?000` and `\bmargin\b`, assert every `priceInput`/`percentInput` cell has
`value === null` and no formula, and assert every `money` cell is a formula with `cached === 0`.
`*.xlsx` is git-ignored for the same reason — the real Configurator is the price list, and git
history is forever.

## Commands

Node is not on the default PATH, and the default version is too old. Use 22:

```
export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"
```

```
npm test              # tsc -p tsconfig.test.json && node --test dist-test/test/*.test.js
npm run typecheck     # the app and lib/

npm run dev           # http://127.0.0.1:5173
npm run build         # -> dist/
npm run package       # -> dist-package/*.zip
```

`npm test` and `npm run typecheck` both pass before anything is called done.

The test script globs `dist-test/test/*.test.js` rather than passing the directory: `node --test
<dir>` resolves the path as a module on Node 22 and fails.

## Verifying UI and workbook changes

The app can be rendered. Every UI check is `preact-render-to-string` plus a WebKit
snapshot:

```
node tools/render_step.mjs <step> <out.html> [scrollPx] [locale]   # reads dist-test/: npm test first
qlmanage -t -s 1100 -o /tmp /tmp/c.html   # WebKit; renders HTML and .xlsx
python3 tools/xlsx_dump.py <file.xlsx>    # stdlib-only; pipe through sed to redact prices
```

Step keys are `fleet series discrete contract results`; `scrollPx` shifts the page up to reach
content below the first screenful, and `locale` is `en` or `de`.

Worth the round trip when **layout or wording** changed, or when two figures could disagree with each
other. Not worth it for a rename or an engine change — the tests cover those. Hover, focus and click
behaviour is reasoned about, never observed, so say so rather than claiming it works.

## Structure and invariants

- `lib/` is portable by test: no `document.` / `window.` / `localStorage` / `navigator.` / `fetch(` /
  `Blob(` / `process.`, no `@angular`, `@c8y` or `preact`, and every import relative and resolving
  inside `lib/`. It survived being ported into an Angular app once, which is what that guard bought.
  `document.`, `window.`, `navigator.` and `process.` need the dot to touch a property name, so
  prose ending in "…the retention window." is fine — but **`localStorage` and `preact` are matched
  as bare words**, so they cannot appear in a comment either.
- `lib/scenario/edits.ts` holds every immutable scenario edit. The store is three lines over it:
  hold the scenario, call one of these, keep what comes back. Persistence is *not* there, because
  `lib/` may not see browser storage.
- `normalise()` in `lib/scenario/edits.ts` is the compatibility layer for saved scenarios (browser
  storage and exported JSON). A rename that silently drops metrics would under-count, which is the
  one failure this tool cannot have — migrate the old value there and test it.
- **A test that reads source files has to find the repo first.** Tests run compiled, from
  `dist-test/test/`, where `resolve(__dirname, '..')` is `dist-test/` and there is not one `.ts` file
  to be found — two guards were passing on an empty string that way. Walk up to the `package.json`
  that has `lib/engine` beside it, as `test/engine.test.ts` does.

## Vocabulary, and what the code calls things

- A **series** is one named value over time (the industry says "datapoint"). A **measurement type**
  is the fragment carrying a set of series under one timestamp.
- **There is one rhythm.** A status or flag is a series read on an interval like any other; the
  `state` kind and its on-change cadence are gone (CONCEPT.md §4.4). `normalise` converts a saved
  one, `perDay` becoming `86400 / perDay` seconds, so the message count is untouched — get that
  conversion wrong and a reloaded scenario is quoted at seventy times its volume.
- What replaced the structural guarantee is **L2**: a warning when a series whose name reads as a
  status is sampled faster than every 15 minutes. `looksLikeFlag` in `lib/engine/types.ts` is the
  predicate, and it reads the name, so it is advice — no figure depends on it.
- The metric kinds are `continuous | occurrence | condition | inventory | command`. `'fact'` was the
  old name for `inventory`, `'state'` the old flag kind; both are still accepted on load.

## Strings, and the two languages

- **No prose in a component.** Every user-visible string lives in `lib/i18n/en.ts` (the source of
  truth) with a German twin in `de.ts`, typed `Record<Key, string>` so a missing translation is a
  compile error. Components call `t('key')`, `<Rich k="key" />` for one marked-up string, or
  `<Prose k="key" />` for paragraphs.
- The catalogue's markup is `**bold**`, `*emphasis*`, `` `code` `` and a blank line between
  paragraphs. Punctuation is literal — em dashes and curly quotes, not HTML entities.
- **Prose says "create" and "update", never `POST` and `PUT`.** The reader being taught is modelling
  a fleet, not writing the client. The one place the verb survives is the payload panel's request
  line (`POST /measurement/measurements`), which comes from `lib/engine/payload.ts` and is the
  actual call a developer makes — API surface, like the REST paths beside it.
- **Short.** A teaching paragraph earns its length by changing a number or preventing a mistake; an
  illustration that restates the paragraph above it does not. Avoid a coy headline that withholds
  the point ("this one costs more than it looks") — state the point ("one command is more than one
  message"). The bodies were cut by about a third in one pass; do not grow them back.
- Engine-side prose travels as keys plus parameters, never as sentences: `Finding.titleKey`,
  `PayloadExample.noteKeys`, `LineItem.helpKey`, `Seed.blurbKey`.
- **What stays English** (`NOT_TRANSLATED` in `lib/i18n/index.ts`): Configurator row labels and
  units, counter names, the metric catalogue, REST paths, and the generated workbook, which reads
  the English catalogue directly rather than keeping a second copy of it.
- Numbers and month names come from `Intl` via `lib/format`, which holds the session locale as
  module state — `setFormatLocale` — so `n()` and `compact()` did not each grow a parameter.
- `test/i18n.test.tsx` enforces the rest: no empty or copy-pasted German, matching placeholders, no
  dead keys, and no English function words left on a German render of any step. The dead-key scan
  reads every `.ts`/`.tsx` under `src/` and `lib/` **except paths containing `/i18n/`** — so a key
  used only inside an `i18n/` folder does not count as used, and would be reported dead.
- **German runs about a fifth longer than English**, so a new string in a fixed-width row is a layout
  change: snapshot the German render too. The top bar is the tight one — it is capped at 1240 px and
  already wrapped once.

## Docs, and keeping the cost of a change down

- **CONCEPT.md** is the design doc: bump the rev line and say what changed when the design does, not
  when an implementation detail does. **README.md** is for someone using or deploying the tool --
  usage and deployment only; build, test, layout and invariants go in **DEVELOPMENT.md**.
- **No step ordinals outside the wizard table in CONCEPT.md §6.** That table's `Key` column
  (`fleet`, `series`, `discrete`, `contract`, `results`) is the stable handle: code
  comments name the component, tests are named after the key, prose names the screen. Reordering the
  wizard should touch `steps.ts` and one table row.
- **No counts that go stale in docs** — test totals, finding totals, line counts. They are a
  mandatory edit on every change and nobody acts on them.
- **An input is asked once, in the place it is used.** Two steps merged because one asked for a
  quantity per contract period while the next was where periods were created.
- Comments in this repo say *why*, at length, where the reasoning is not obvious from the code. Match
  that when editing them; do not add a comment that only restates the line beneath it.

## Known unknowns

- Storage bytes are measured per document (CONCEPT.md §4.6), but events and alarms have no spread of
  their own, operations are not measured at all, and the DataHub ratio is still "to be verified".
  The tool reports the range rather than a midpoint on purpose (`lib/engine/storage.ts`).
- A live tenant's monthly Messages and ODS are on the CTC Metrics Dashboard (CONCEPT.md §11), but
  no ground-truth test compares them with the engine yet, and that dashboard leaves operations out.
  Pre-fill is still unbuilt.
