# Changelog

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
