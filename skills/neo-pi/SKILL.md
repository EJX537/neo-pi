---
name: neo-pi
description: Build a pi extension on neo-pi's api (import { neo } from "neo-pi"). Use when an extension adds modal keys or contexts, panes or float windows in pi's fullscreen TUI, transcript cells and their actions, copy behavior, animated cell text, patches on pi internals, or a reload hold.
license: MIT
---

# Building on neo-pi

neo-pi is a pi extension that adds a modal, neovim-style layer to pi's fullscreen TUI. Other
extensions build on its api. This skill is for using that api from another extension. To
change neo-pi itself, read `AGENTS.md` at the package root instead.

Paths below are relative to this skill's directory.

## The api

Import one object. No file inside `src/` is part of the api.

```ts
import { neo } from "neo-pi";
import type { Buf, Win, LayerBindings } from "neo-pi";
```

| Namespace | What it holds |
| --- | --- |
| `neo.keys` | contexts, modes, commands, binding layers, surfaces, `getModes()`, reload holds |
| `neo.windows` | buffers, splits, float windows, layouts, window events |
| `neo.cells` | which components are cells, their actions, block splitters, the code renderer, user cells |
| `neo.copy` | the copy protocol keys a component declares its text under |
| `neo.ui` | drawing helpers: `Lines`, `Row`, `frame`, `toolBox`, chips, spinners, `fit`, `truncate`; `registerTool(name, { label, glyph })` gives a tool you add its icon and label wherever only its name is known; `registerRail(painter)` paints the first column of framed cells, and `rail(theme, tone)` gives that column to a cell of your own |
| `neo.live` | animate part of a cell without re-rendering it |
| `neo.patch` | layered patches on pi internals, ordered and replaced by owner |
| `neo.preview` | draw a session branch the way pi's log draws it |
| `neo.defaults` | the ids of neo-pi's own contexts, such as `TREE` |
| `neo.notify` | a short-lived notice that does not write to the transcript |

## Rules that break code when ignored

1. **Read a member per call.** Write `neo.ui.oneLine(text)` at the call site. Never write
   `const { oneLine } = neo.ui` at module scope: a `/reload` installs a new api behind `neo`.
2. **Register in the factory, and return or keep the disposer.** Registrations such as
   `neo.keys.registerContext` and `neo.cells.registerCell` queue until neo-pi loads, so load
   order does not matter. Call the disposer on `session_shutdown`.
3. **Re-register on every load.** The same id replaces the earlier entry, so a reload does not
   stack.
4. **Everything else throws until neo-pi loads.** Call `neo.windows`, `neo.ui` and the rest
   from a draw, a key handler or an event, never at module scope.
5. **Most of neo-pi needs fullscreen mode.** Keys, windows, the cell menu and copy do nothing
   in regular mode. `openWin` for a split throws outside fullscreen. Cell drawing and reload
   holds work in both modes.
6. **Register a context before a window opens on a buffer in it.**
7. **`neo.windows` is unstable.** Any release may change the buffer types, the float options
   and the built-in buffers. Pin the neo-pi version.

## Tasks

Read the doc section for the task before you write code. The docs hold the full signatures,
worked examples and pitfalls.

| Task | Read |
| --- | --- |
| Add keys, a context, a mode or a command | `../../docs/keys.md`: "The core model", "Surfaces", "Worked example" |
| Open panes or a layout over the screen | `../../docs/windows.md`: "Buffers and windows", "Layouts", "Covering the screen", "A full example" |
| Show a live pi-tui component in a window | `../../docs/windows.md`: "Line buffers and component buffers" |
| Show a popup or a widget over the screen | `../../docs/windows.md`: "Float windows" |
| Take the mouse in a pane | `../../docs/windows.md`: "The mouse hook" |
| Make a component a cell, or add an action to a cell kind | `../../docs/cells.md`: "Cells", "Adding an action to a kind" |
| Split assistant replies into blocks, or draw code fences | `../../docs/cells.md`: "Blocks" |
| Paint the rail of framed cells | `../../docs/cells.md`: "The rail" |
| Draw user messages | `../../docs/cells.md`: "User cells" |
| Make a copy take source text, not drawn rows | `../../docs/cells.md`: "The copy protocol" |
| Animate a spinner or a timer in a cell | `../../docs/cells.md`: "Animation" |
| Patch a pi internal | `../../src/patch/README.md` |
| Refuse `/reload` while background work runs | `../../docs/architecture.md`: "Reload holds" |
| Show a notice over a covering layout | `../../docs/windows.md`: "Notices" |

Each of `keys.md`, `windows.md` and `cells.md` has a "Pitfalls" section near its end. Read it before
you finish.

## A minimal extension

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { neo } from "neo-pi";

export default function (pi: ExtensionAPI) {
  const offs = [
    neo.keys.registerContext({ id: "files", modes: { normal: true }, defaultMode: "normal" }),
    neo.keys.registerCommand("files.open", { description: "Open file", run: () => {} }),
    neo.keys.setLayer({
      source: "files",
      priority: neo.keys.EXTENSION_PRIORITY,
      bindings: { "files:normal": { o: "files.open" } },
    }),
  ];
  pi.on("session_shutdown", () => {
    for (const off of offs.reverse()) off();
  });
}
```

A command returns `false` to decline its key. The full shapes are in `../../docs/keys.md`.
