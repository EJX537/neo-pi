# neo-pi TODO

Open work. Finished work goes in `CHANGELOG.md`.

## An editor at a cell

Place a text editor in a float anchored to a transcript cell.

- A component buffer can host the editor. Use a second `Editor` instance: moving pi's main
  editor out of `editorContainer` would break pi's own references to it.
- A component buffer takes keys through its buffer's neo-pi context. The editor needs raw
  pi-tui focus instead, so a component buffer must say which kind of input it wants. Without
  that, every editor-like surface repeats the main editor's special case.

## Component buffers: what is left

- **Scroll.** `winScroll` does nothing for a component buffer whose component is not a
  `ScrollView`. Decide whether the window wraps the component in one.
- **Line renderers.** The mermaid viewer, the subagents card, the tasks popup and the help menu
  are line buffers with their own adapters. Port one only when it needs live component behavior.

## Before 1.0.0

- **`windows` is unstable.** Settle the buffer types, the float options and the built-in
  buffers. See "Unstable areas" in `docs/architecture.md`.
- **npm.** `package.json` keeps `"private": true`. Remove it to publish.
