# input-enhanced

The input bar from my pi setup, shared as an example of an extension built on neo-pi. It is not a
package: copy what you want from it.

![The input bar while the agent works](screenshot.png)

It replaces pi's input editor with a rounded frame that carries the session's state on its borders,
and hides pi's footer and working indicator, which would show the same things twice.

| Where | Shows |
| --- | --- |
| above the frame, while the agent works | an animated bar, the current activity (`running read`), and the time |
| top border, left | the model, the thinking level, the folder, the git branch and its changes |
| top border, right | context use against the model's window, and a token estimate of the draft |
| bottom border, left | neo-pi's mode (`INSERT · input`), then the statuses other extensions set |
| bottom border, right | the last turn: cost, output tokens, cache reads, uncached input and duration |

In the picture, `5h 44% ↻22:10 · 7d 19% ↻Sun 08:00` is a status from another extension of mine,
which this frame draws among the statuses.

## What it uses from neo-pi

- `mode.ts` draws neo-pi's mode on the bottom border. It subscribes with `neo.keys.subscribe`,
  formats the mode with `neo.keys.formatMode`, and calls `neo.keys.claimIndicator` while the frame
  is mounted, so neo-pi does not also show the mode on its own line.
- `early-mount.ts` patches pi's `interactiveInit` through `neo.patch`, so pi's stock editor does
  not flash for a frame before the custom one mounts.
- `editor.ts` repaints through `neo.ui.requestRepaint`.
- `icons.ts` reads `NERD_FONTS` from neo-pi to pick Nerd Font icons or plain characters.

## Other extensions

`api.ts` lets other extensions add segments to the four corners of the frame with
`registerSegment`. The registry lives on `globalThis`, so the order in which pi loads the
extensions does not matter.

## Files

| File | Holds |
| --- | --- |
| `index.ts` | the entry: installs the editor and the empty footer on `session_start` |
| `editor.ts` | the frame and its segments |
| `metrics.ts` | context use and turn totals, read from the session's entries |
| `animation.ts`, `colors.ts` | the activity bar, the pulses and the theme colors |
| `border.ts` | fitting segments into a border |
| `git.ts` | the branch's change counts |
| `api.ts` | the segment registry |
| `mode.ts`, `early-mount.ts`, `icons.ts` | the neo-pi parts above |

The colors come from pi's active theme. The icons need a Nerd Font. Set `PI_NERD_FONTS=0` to use
plain characters instead.
