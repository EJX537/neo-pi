# Changelog

## Unreleased

- **neo-pi no longer draws the rail of framed cells.** `ui.frameLines` keeps its layout and background
  and leaves the first column blank. **`ui.registerRail(painter)`** lets an extension paint that
  column for a theme and a tone, and **`ui.rail(theme, tone)`** gives the column to a cell that puts it
  in front of rows of its own. This changes how cells look: without an extension that registers a
  painter, they have no rail. New types `RailPainter` and `FrameTheme`.
- **`ui.toolBox` has the rail column too**, so its content is one column narrower. Its theme needs
  `fg` now as well as `bg`, and in place of `isError` it takes a function that gives the tone, for an
  entry whose state still changes.

## 0.2.1

- **`openWin` takes `size: "auto"`** for a split `above` or `below`: a window as tall as its content.
- A dialog over a layout that covers the screen draws alone. It brought the whole dock back, so the
  footer showed below it.
- **Deleting a word or a line closes pi's autocomplete menu.** pi refreshed an open menu after one
  typed or deleted character, but not after `ctrl+w`, `ctrl+u`, `ctrl+k`, a yank or an undo, so the
  `/`, `@` and extension menus stayed open over text that was gone. This also works in regular mode
  (new patch target `Editor.handleInput`).

## 0.2.0

- **A click on an inline image, or `enter` on its cell, opens an image viewer** over the whole screen: `h` `j` `k` `l` or a
  drag pan, `+` `-` or the wheel zoom, `0` fits, `n` `p` and the footer's controls step through the
  images of the session branch, and `q` or escape close it. It draws the session's image, not the
  small copy, and uploads it once. Fullscreen and the kitty protocol only. New context
  `images.viewer` with the `images.*` commands, which can be rebound. A click that drags still
  selects. `shift+enter` and `Z` now expand the session cursor's cell, which `enter` no longer does
  for a cell with an image. The api does not change.
- **Inline images go to the terminal at the size of their cells** (`display.imageDownscale`, on by
  default). pi sent each image at its source size, so scrolling past large screenshots stalled
  while the terminal decoded them again. pi's own image draws first, and the small one replaces it
  when the resize ends. Fullscreen and the kitty protocol only; the session and the model keep the
  source (new patch target `Image.render`).
- **A wheel scroll over an image no longer uploads it again at each step.** pi draws the cell under
  the pointer at a second width on every mouse event, and each drawing was a new upload. The image
  now keeps its drawing while its columns stay the same (same switch).
- **`ui.attachments()`** lists the rows attached below cells now, so an extension that takes cells out
  of the transcript can leave the ones another extension is using.
- **`patch.showModelSelector`** is a patch target: an extension can open its own view in place of pi's
  model selector. **`patch.showScopedModelsSelector`** is the same for `/scoped-models`, and
  **`patch.showThinkingSelector`** for `/thinking`.
- **`patch.handleSessionCommand`** is a patch target: an extension can show `/session` in its own view.
- **`patch.interactiveMode()`** gives pi's live `InteractiveMode`, or undefined before it runs.

## 0.1.7

The api does not change.

- A layout, and the last window of a deleted buffer, give the log its window back at
  `session_shutdown` also after neo-pi's own contexts are gone. Quitting or reloading pi with an
  extension's view open printed "the layout could not put its buffer back", and after a reload the
  view kept the window.
- The log no longer keeps rows the dock needs when the terminal gets shorter after `ctrl+w =` or a
  resize of its windows. The blank row above the prompt disappeared, and stayed gone.

## 0.1.6

The api does not change.

- `winMove` without a target on the only window in the tree leaves it where it is. A float in the
  list, such as the hint float `ctrl+w` opens, let it unseat that window and leave the tree with no
  window at all.
- `winClose` refuses to close the last window in the tree while a float is open, instead of
  closing it and throwing, and the window that takes the cursor is always one that is still open.
- `layout.close()` puts the log back in a tree window when a float is the current window, and a
  failed restore no longer keeps the screen covered.
- A refused `openLayout` changes nothing: its checks run before a covering layout closes the one
  holding the screen, and a listener that leaves fullscreen inside that close leaves no window or
  screen token behind.
- A float that is not the current window no longer takes pi-tui's focus when a capturing overlay
  that held it closes, such as the transcript search: its keys keep reaching the prompt.
- Two model-based suites: `tests/model-windows.mjs` checks the window state's invariants over
  random sequences of api calls, and `tests/model-keys.mjs` walks every reachable state of the key
  cursor.

## 0.1.5

- **pi 1.12.0.** `piVersions.max` is 1.12.0, and the dev dependencies pin 1.12.0. No code or api
  change.

## 0.1.4

- **`ui.registerTool(name, { preview: "plain" })`** draws the tool's calls in a session preview with
  pi's plain cell, for a renderer that attaches to the live session while it draws. neo-pi no longer
  holds a list of such tools by name, so an extension with one has to set it.
- An image on screen no longer slows every frame: its data is taken out of a row before the row is
  measured. On a session with 237 MB of images and a full-height float, a scroll answers in 12 ms
  instead of 95, and a typed character in 7 ms instead of 73.
- The suites need no other extension, and `NEO_PI_CONSUMERS` is gone.

## 0.1.3

The api does not break.

- **`ui.attachBelow(cell, component, { slot, reveal })`** takes a slot, so two extensions can attach
  rows to one cell, and `reveal: false` for rows that must not scroll the view.
- A vertical separator runs through pi's blank row under the transcript, so it meets what is below.
- The transcript cell under the mouse pointer is highlighted, in a lighter tint than the cursor's.
  `keys.focusTints` returns it as `hover`. A fold's item with its open body, and a registered cell drawn inside another
  cell, light once more on top of it. A component with its own `toggleAt(row)` adds `itemAt(row)` to
  light its items, as `FoldList` does.
- A click, or `enter`, in the open body of a `FoldList` item closes that item. It used to expand the
  whole cell. `enter` leaves the caret on the item's head.
- A focusable float beside the transcript no longer ties a mouse
  selection to the screen: a drag in a table selects the block of cells, and any selection scrolls
  with its text.
- A selected block of table cells is highlighted without the borders between its columns, as it was
  already without the lines between its rows.
- A drag up or left after a double- or triple-click in a table selects the block of cells. It used to
  stay in the column it started in.
- **`cells.entryOf(cell)`** also finds the entry of a tool cell from before a compaction.
- **`windows.openWin(buf, enter, { split, separator: false })`** opens a window with no separator
  beside it.
- A window or a float on the right of an image in the transcript no longer misses the image's first
  row.
- A window opened `above` or `below` with a `size` keeps it when the terminal is resized, as one
  opened `left` or `right` does: the window it split takes the rest.
- The session cursor stays on its cell when pi rebuilds the chat, as `/compact` does.
- Leaving a message leaves the session cursor on the cell under the caret, also when cells were added
  below in the meantime. It used to move to the newest cell.
- The terminal's own cursor follows the caret in a message. It was hidden, at the last place written.
- A window whose height changes is drawn at the new height in the same frame, not one frame later
  (a layer on `TuiAltScreen.refreshSearch`).
- A terminal resize draws the cells on screen first, while the transcript follows its end. The cells
  above render once the width holds still, or at the next key. On a session of 447 cells and with the
  consumers loaded, a frame at a new width takes about 6 ms, where it took about 87 ms.
- A streamed update of a reply costs less: splitting it into blocks skips the inline Markdown pass
  outside tables, and the cell list keeps the blocks of every message that did not change.

## 0.1.2

Primitives for an editor at a transcript cell. The api does not break.

- **pi 1.10.0 is the minimum.** `piVersions.min` moves from 1.8.0 to 1.10.0. An older pi still
  loads neo-pi, and gets the version warning.

- **`cells.sessionCell()`** returns the cell under the session cursor, also a cell with no
  registered kind. `keys.subscribe` already reports each move.
- **`cells.entryOf(cell)`** returns the session entry id behind a cell. A block resolves through
  its message, and a tool cell through the assistant entry that holds its call. A layer on
  `InteractiveMode.addMessageToChat` (`src/patch/messages.ts`) records the message behind each
  live component, which pi gives no `messageId`.
- **`ui.attachBelow(cell, component)`** draws a component's rows below a cell, in a layer on
  pi-tui 1.11's `Container` line assembly (`src/host/attach.ts`). The chat's `children` stay
  pi's, so the cell cursor skips the rows. Rows that grow scroll into view. It does nothing
  before pi-tui 1.11.
- **`windows.holdPrompt(owner)`** keeps the prompt window at 0 rows in every context while pi's
  editor keeps its focus. A dialog in the prompt's slot still draws.

## 0.1.1

- **pi 1.11.0.** `piVersions.max` is 1.11.0, and the dev dependencies pin 1.11.0. pi-tui 1.11
  keeps a container's `childLines` as entries joined on demand, and draws the editor through
  `getVisualLayout` and `layoutRows`. `src/patch/children.ts` and `src/host/editor-layout.ts`
  read both shapes, so 1.8.0 to 1.10.0 still work. No api change.
- **Keys render at once again.** pi-tui 1.11 spaces content frames by their cost, up to 100 ms,
  and only input that reaches the focused component skips the wait. A key neo-pi consumes now
  promotes the content frame it asked for (`src/host/immediate.ts`). With 50 ms frames and
  keys 30 ms apart, 1.11 drew 11 frames for 30 keys (p90 84 ms); now 30 (p90 12 ms).
- **pi's compacted-history notice is one cell.** pi 1.11's unexported
  `CompactedHistoryNoticeComponent` is matched by class name, so `j`/`k` no longer stop on each
  of its text rows. `isCell` answers true for it.
- **Source-mode copy keeps links.** pi 1.11 prints ` (target)` after a link it cannot open, and
  after every link with `markdown.showLinkUrls`. `copyMarkdown: "source"` copied such a paragraph
  as drawn; it now lines the printed target up with `](target)` and copies `[text](target)`.
- **No live markers in the external editor's transcript.** pi 1.11 prints the transcript through
  a fresh `TuiMainScreen` while the external editor runs, past `applyLineResets`. The live layer
  now also strips its markers in `prepareTextLine` (new patch target `TuiBase.prepareTextLine`).
- **Leaving the prompt closes pi's autocomplete menu.** A menu open when escape took the keys to
  the session, or one whose request answered after that, stayed drawn with its keys going to the
  session; in pi 1.11 enter on it is then used up without sending. The host now calls the
  editor's `cancelAutocomplete` when the prompt loses its cursor (`src/host/autocomplete.ts`).

## 0.1.0

The first release.

- **One entry.** Consumers import `neo` from `neo-pi`, the client (`src/api/client.ts`). It
  evaluates 10 modules, queues registrations until neo-pi installs, and forwards the rest.
  Loading all 24 extensions of the reference setup went from 234-245 ms to 180-191 ms.
- **Modal keys.** Contexts, modes, commands and binding layers, with `neo-pi.json` and
  `neo-pi.ts` for the user's config.
- **Cells.** Any component can be a cell, with actions, a right-click or `.` menu, toggling,
  block splitters, user cell renderers and the copy protocol.
- **Windows.** Neovim-style buffers, splits, layouts and float windows in pi's fullscreen
  layout. A buffer is a line buffer (`render(width, height)`) or a component buffer (one live
  pi-tui component in one window). pi's transcript and dock are component buffers that pi owns.
- **Notices.** `neo.notify`, and pi's own warnings, errors and statuses, show over a covering
  layout as a float or a `msg` window. `g<` and `/neo-pi messages` open the history.
- **Reload holds.** `holdReload` refuses a `/reload` while background work runs.
  `/neo-pi force-reload` drops every hold.
- **Tool looks.** `neo.ui.registerTool(name, { glyph, label })` gives an extension's tool its
  icon and label. It queues like the other registrations and returns a disposer. The built-in
  table holds pi's own tools and the shared kinds. A tool without a registration draws the
  wrench and its name split on `_` and `-`.
- **One log for every failure.** `src/log/` records `{ level, source, message, detail, count }`
  into a ring of 200 entries on `globalThis`, appends each distinct message to `neo-pi.log` in
  pi's agent directory (5 MB, rotating to `neo-pi.log.1`), and shows it once as a notice.
  `/neo-pi log` shows the ring. `capture(source, what, fallback, fn)` wraps a boundary callback.
- **Rails.** A second copy of neo-pi from another directory is refused, and a pi outside
  `piVersions` (1.8.0 to 1.10.0) gets one warning.
- **Tests.** The suites, the harness and the patch-target check run against the pi packages
  pinned as dev dependencies. `NEO_PI_CONSUMERS` adds the checks that draw neo-pi's consumers.
- **`AGENTS.md`** for working on neo-pi, and the **`neo-pi` skill** (`skills/neo-pi/`, declared in
  `pi.skills`) for building on it.
