# neo-pi TODO

Open work. Finished work goes in `CHANGELOG.md`.

## An editor at a cell

Place a text editor in a float anchored to a transcript cell. neo-pi-inline-editor already draws
pi's main editor below a cell, with `neo.ui.attachBelow` and `neo.windows.holdPrompt`: the editor
stays in `editorContainer`, and only its rows move. What is left is an editor in a window of its
own.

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

## Keys per cell kind

A key binds one command per scope, and the scope is `<context>:<mode>` only. Every transcript cell
is in `session`, so two extensions cannot give one key a meaning per cell kind: dynamic-bash-cell
wanted `r` to run a code block, and neo-pi-inline-editor wants `r` to replace a user message.
A command that declines does not fall through to a lower binding; the key goes to the surface's
`unbound`. dynamic-bash-cell now binds no key, so neo-pi-inline-editor owns `r`.

Options:

- A binding that runs the cursor cell's action with a given id, such as `r` → the `run` action.
  Each extension adds that action to its own kind (`registerCellAction`), and the key works on
  every kind that has one.
- Let a declined command fall through to the next binding along the scope chain and the layer
  stack, instead of going to `unbound`.
- A cell-kind part in the scope, such as `session:normal:code`.

## Mode colours

Each mode names a theme role: NORMAL is `accent`, INSERT `success`, VISUAL and V-CELLS `warning`
(`src/defaults/index.ts`). Under catppuccin-mocha, `accent` is mauve, so NORMAL is purple, while
catppuccin's lualine theme draws normal blue, insert green and visual mauve. neo-pi-statusline
maps the modes itself for now (`MODE_ROLES` in `neo-pi-statusline/statusline.ts`).

Options:

- Change the defaults to roles that match lualine under catppuccin: NORMAL a blue role such as
  `syntaxFunction`, VISUAL `syntaxKeyword`. pi's theme has no role named for blue, so another theme
  may draw a different colour.
- Let `neo-pi.json` set a mode's colour role, so a user picks it without code.
- Publish the colour on `ModeState` as a resolved role, so a consumer that maps modes itself
  (neo-pi-statusline) can drop its copy.

## Publish to npm from a tag

npm is behind the GitHub tags: neo-pi is at 0.1.1 there and dynamic-bash-cell at 0.1.0, since a
manual `npm publish` asks for 2FA each time. npm's trusted publishing lets a GitHub Actions
workflow publish without a code or a stored token.

- Add a workflow to both repos that runs `npm publish` when a `v*` tag is pushed.
- On npmjs.com, link each package to its GitHub repo and workflow. This is done once per package,
  by hand.
- Publish neo-pi first, then raise dynamic-bash-cell's `"neo-pi": "^0.1.0"` to `^0.1.3`: its hover
  highlight and its type check need that version.
- Until then, consider putting the GitHub install before the npm one in the READMEs.

## Before 1.0.0

- **`windows` is unstable.** Settle the buffer types, the float options and the built-in
  buffers. See "Unstable areas" in `docs/architecture.md`.
