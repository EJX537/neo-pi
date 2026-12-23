# Working on neo-pi

neo-pi is a pi extension: a modal, neovim-style layer for pi's fullscreen TUI, and the api other
extensions build on. This file is for changing neo-pi itself. To build on it, use the `neo-pi`
skill in `skills/neo-pi/`.

## The rule

neo-pi preserves pi's default behavior and never changes the agent: no tools, no messages, no
system prompt, no model. A change that breaks this does not go in. See the principle in
`README.md`.

## Before you change code

1. Read `docs/architecture.md`: the layers, the startup order, the state on `globalThis`, the
   dependency rules and the pitfalls.
2. Read the doc for the area you change:

| Area | Doc | Code |
| --- | --- | --- |
| keys, contexts, modes, surfaces, the user config | `docs/keys.md` | `src/core/`, `src/host/`, `src/defaults/` |
| buffers, windows, floats, layouts, notices, previews | `docs/windows.md` | `src/windows/`, `src/notices/`, `src/preview/` |
| cells, actions, blocks, copy, animation, `ui` | `docs/cells.md` | `src/cells/`, `src/actions/`, `src/blocks/`, `src/copy/`, `src/live/`, `src/ui/` |
| patches on pi internals | `src/patch/README.md` | `src/patch/` |
| the consumer api | `docs/architecture.md`, "The consumer api" | `src/api/` |

## Rules a change keeps

- **Name no extension built on neo-pi**, in docs, comments or code. neo-pi is the foundation and does
  not know what is on top of it. Write "an extension", and make an example stand on its own.
- **Import nothing outside `src/`** but `@earendil-works/*` and `node:*`. neo-pi has no
  dependencies. `tests/boundary.mjs` checks this.
- **State that outlives a `/reload` lives on `globalThis`** under a `Symbol.for` key, read
  through `sharedState` (`src/core/global.ts`). pi re-evaluates every module on a reload.
- **A change to the shape of shared state upgrades it in place.** A new key would leave the
  mounted tree with the old copy. `src/windows/state.ts` (`migrate`) is the example.
- **Patch pi only through `src/patch/`**, by declaring a target in `targets.ts` and layering on
  it with an owner. Never assign a pi method directly.
- **A new api member goes in `src/api/neo.ts`.** A registration that returns a disposer also
  goes in `QUEUED` in `src/api/client.ts`.
- **Fullscreen features stay inside fullscreen.** Outside it, pi's own behavior stays.
- **A change to the api goes in `CHANGELOG.md`** under "Unreleased", with what it breaks.
- **Docs say what the code does now.** History, measurements and what was tried belong in
  `CHANGELOG.md` or the commit, not in `docs/`.

## Check a change

```sh
npm install          # the pi packages pinned as dev dependencies
npm run check        # tsc over src/
npm test             # every suite in tests/; node scripts/test.mjs <suite> runs one
npm run check:patches
```

`NEO_PI_CONSUMERS=/path/to/extensions npm test` also runs the checks that draw
extensions built on neo-pi. Without it they report as skipped. `PI_NODE_MODULES=/path/to/node_modules` runs the suites against another pi build.

The suites drive a real `TuiAltScreen` over a fake terminal. Add a check to the suite of the
area you change. A behavior a test cannot reach needs a run in a live pi in fullscreen mode.
