# neo-pi

A pi extension that adds a modal, neovim-style layer to pi's TUI and an API
that other extensions build on.

neo-pi is experimental. Expect breaking changes between releases, and report bugs at
<https://github.com/EJX537/neo-pi/issues>.

neo-pi is built for pi's fullscreen mode. Regular mode is not tested, and support for it is
not explicit.

## Principle: neo-pi preserves pi's default behavior

neo-pi is a superset of pi's harness. It never changes the agent.

- **It adds:** an API for other extensions, and basic TUI improvements in fullscreen:
  - modal keys over pi's own surfaces: normal and insert modes, and a cell cursor in the
    transcript with vim motions, counts, half-page scrolls and `/` search;
  - a text caret inside a message, `v`/`V` selection, and `y` to copy;
  - tables drawn as cells, and `enter` to toggle the cell under the cursor;
  - a glyph and a readable label for pi's own tools, and `Thinking:` before a reasoning block;
  - inline images sent to the terminal at the size they show, so a large screenshot costs less to scroll past;
  - a click on an inline image, or `enter` on its cell, opens it over the whole screen, with zoom, pan and the session's other images;
  - pi's warnings, errors and statuses as floats or in a `msg` window, with the message
    history pager on `g<`;
  - `<leader> ?` for every shortcut, in-place animation for a cell's `live` glyphs, and macOS
    wheel acceleration.
- **It never:** registers tools, sends or rewrites messages, edits the system
  prompt, changes the model or thinking level, or alters what pi does with a
  turn.
- **Agent changes live elsewhere.** Anything that changes what the agent sees
  or does belongs in a separate extension that uses neo-pi's API. neo-pi may
  expose the hook point, but it does not use it to change the agent itself.
- **Off means pi.** With a neo-pi feature off or unused, pi behaves as it does
  without neo-pi.

When a change would break this rule, it does not go into neo-pi.

## Install

```sh
pi install npm:neo-pi
# or from git, pinned to a release tag
pi install git:github.com/EJX537/neo-pi@v0.2.1
```

neo-pi needs pi's fullscreen mode: set `"tuiMode": "fullscreen"` in pi's `settings.json`.

## Use

```ts
import { neo } from "neo-pi";

neo.notify("hello", { kind: "info" });
```

`neo` holds one namespace per area: `keys`, `cells`, `copy`, `patch`, `defaults`, `ui`,
`windows`, `live` and `preview`. Types come from the same module. pi may load neo-pi before or
after a consumer: registrations queue until it installs. Read a member per call, as
`neo.ui.oneLine(text)`, because a `/reload` replaces it.

| Area | API |
|---|---|
| Modal keys | contexts, modes, commands and binding layers (`registerContext`, `registerMode`, `registerCommand`, `setLayer`); `getModes().run(id)` runs a command from input that is not a key, such as a click |
| pi's host | surfaces that tie a context to pi's focused component (`registerSurface`), the running host (`getModes`) |
| Cells | any component can be a cell (`registerCell`); extensions add actions to a kind (`registerCellAction`); a right-click on a cell or `.` opens its action menu; a kind expands and collapses its cells with `toggle`, and `enter` runs it on the cursor's cell, or on the item under the caret inside one |
| User cells | `registerUserCellRenderer` supplies the rows a user message draws, with the content columns a copy leaves its frame out by; neo-pi owns the one patch on pi's `UserMessageComponent.render` and the actions layer draws nothing on it |
| Blocks | `registerBlockSplitter` splits assistant replies into blocks; neo-pi splits tables itself, and `registerCodeRenderer` makes code fences cells |
| Copy | a copy protocol that blocks use to declare their source text, rows, columns and where a frame's rows came from |
| Animation | `live`, `spinner`, `elapsed`: animate part of a cell without re-rendering it |
| Buffers and windows | neovim-style `createBuf`, `openWin`, `openLayout` and events, in pi's fullscreen layout, and float windows outside the window tree (`openWin(buf, enter, { float })`, with `anchor`, `row`, `col`, `width`, `height`, `layout` and focus); a line buffer draws rows and takes the mouse through its `mouse` hook, and a component buffer shows one live pi-tui component in one window |
| Tool looks | `registerTool(name, { glyph, label })` gives a tool you add its icon and label, for every surface that holds only the tool's name; pi's own tools are built in |
| The rail | `registerRail(painter)` paints the first column of framed cells in the colour of their state; neo-pi leaves that column blank |
| Patch points | `neo.patch`: layered patches on pi internals, ordered and replaced by owner |
| Reload holds | `holdReload` refuses a `/reload` while the background work behind a hold runs; `activeHolds` lists them, with the callback that ends that work |
| Notices | `neo.notify` shows ephemeral messages over a covering layout, as a non-capturing float or a `msg` window; the history pager opens with `g<` or `/neo-pi messages` |

neo-pi is at 0.2.1, and any release may break the api. See "Unstable areas" in
[`docs/architecture.md`](docs/architecture.md).

## Configure

Both files live in pi's agent directory. `neo-pi.json` binds keys and sets the window,
notice and display options, validated by `neo-pi.schema.json`. `neo-pi.ts` is the same config
as code, like neovim's `init.lua`, and runs after it. `/neo-pi` lists the contexts, modes,
commands, key map and conflicts. `/neo-pi log` shows the failures neo-pi recorded; each one is
also appended to `neo-pi.log` in pi's agent directory.

## Develop

```sh
npm install   # the pi packages neo-pi is tested against
npm run check
npm test
```

See "Working on neo-pi" in [`docs/architecture.md`](docs/architecture.md).

## Docs

| File | Read it to |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | find your way around `src/`: the client, unstable areas, reload holds, startup, state, tests |
| [`docs/keys.md`](docs/keys.md) | add keys: contexts, modes, commands, layers, surfaces, `neo-pi.json` and `neo-pi.ts` |
| [`docs/windows.md`](docs/windows.md) | open panes: buffers, windows, floats, layouts, the dock, notices, `drawPreview` |
| [`docs/cells.md`](docs/cells.md) | change the transcript: cells, actions, toggling, blocks, the copy protocol, animation, display features |
| [`src/patch/README.md`](src/patch/README.md) | patch a pi internal through a layer |
| [`AGENTS.md`](AGENTS.md) | work on neo-pi: the rules a change keeps, and how to check it |
| [`skills/neo-pi/SKILL.md`](skills/neo-pi/SKILL.md) | build an extension on neo-pi; pi loads it as the `neo-pi` skill |
| [`TODO.md`](TODO.md), [`CHANGELOG.md`](CHANGELOG.md) | see the open work and what changed |

## Acknowledgements

- [neovim](https://neovim.io): the modal model — modes, motions, counts, visual selection,
  buffers and windows.
- [pi](https://github.com/earendil-works/pi): the harness neo-pi extends and the TUI it renders in.

## License

MIT
