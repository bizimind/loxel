# Streamed terminal screens

How terminals are drawn when **Fast Rendering (Preview)** is on (`terminal.fastRendering`, off by default): the terminal host parses a program's output once and streams what changed on its screen, and one worker in each window draws every terminal on one GPU device. With the setting off, and for a session whose host or window cannot do this, a panel is the xterm.js terminal of [TERMINALS.md](TERMINALS.md#client-the-terminal-component). What is the same for both (spawning, environments, claims and sizes, exits, notifications) is described there.

## Why

With xterm.js, every mounted terminal parses its program's output again on the window's main thread and draws it there, each in a WebGL context of its own, of which Chromium allows 16. Cost grows with every busy agent that has a tab, hidden ones included. Here it grows with what is on screen: a hidden terminal is sent nothing, and the main thread neither parses nor draws.

## The path of a frame

```
program ─▶ PTY ─▶ TerminalSession ─▶ @xterm/headless          terminal host
                        │ changed()
                        ▼
                  ScreenSource.capture() ─▶ ScreenStream ─▶ encodeFrame
                                                 │ one frame for each subscriber due
─────────────────────────────────────────────────┼──────────── Unix socket
                                            ScreenRelay        server
─────────────────────────────────────────────────┼──────────── /ws/screens
                  ScreenReceiver ◀─ ScreensConnection          render worker
                        │ ScreenState, rows changed
                        ▼
                  TerminalView ─▶ paintRow ─▶ GpuBackend ─▶ the panel's canvas
─────────────────────────────────────────────────┼──────────── postMessage
                  ScreenTerminal, TerminalInput                main thread
                        keys, pointer, clipboard, sizes ─▶ /ws
```

The worker has a WebSocket of its own, so frames never pass through the main thread, whose socket (`/ws`) keeps what is small and must not wait behind them: attach, input, resizes, claims.

## Modules

| Where                                                   | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [src/terminal-screen/](../src/terminal-screen/)         | What both ends share: a row and a screen ([screen-row.ts](../src/terminal-screen/screen-row.ts), [screen-model.ts](../src/terminal-screen/screen-model.ts)), what a resize makes of lines ([resize-lines.ts](../src/terminal-screen/xterm/resize-lines.ts)), the codec ([row-codec.ts](../src/terminal-screen/row-codec.ts), [screen-frame.ts](../src/terminal-screen/screen-frame.ts)), the receiving end of a subscription ([screen-receiver.ts](../src/terminal-screen/screen-receiver.ts)), text and search ([screen-text.ts](../src/terminal-screen/screen-text.ts))                                                                                                        |
| [src/terminal-host/](../src/terminal-host/)             | [screen-source.ts](../src/terminal-host/screen-source.ts) reads the emulator, [screen-stream.ts](../src/terminal-host/screen-stream.ts) paces and encodes, [hosted-screens.ts](../src/terminal-host/hosted-screens.ts) is `TerminalScreens` over the host's sessions, [socket-screens.ts](../src/terminal-host/socket-screens.ts) and [pooled-screens.ts](../src/terminal-host/pooled-screens.ts) the same interface over a socket and over several hosts, [color-reply.ts](../src/terminal-host/color-reply.ts) answers programs that ask for colors                                                                                                                            |
| [screen-relay.ts](../src/server/screen-relay.ts)        | Passes frames between workers and hosts, unread but for their number                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [screen-protocol.ts](../src/api/screen-protocol.ts)     | What a worker and the server say on `/ws/screens`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [src/terminal-renderer/](../src/terminal-renderer/)     | The worker ([renderer-worker.ts](../src/terminal-renderer/renderer-worker.ts), [renderer.ts](../src/terminal-renderer/renderer.ts)), one view for each panel ([terminal-view.ts](../src/terminal-renderer/terminal-view.ts)), the glyph atlas ([glyph-atlas.ts](../src/terminal-renderer/glyph-atlas.ts)), colors and cells ([cell-colors.ts](../src/terminal-renderer/cell-colors.ts), [row-painter.ts](../src/terminal-renderer/row-painter.ts)), the WebGPU and WebGL2 backends, and the main thread's end ([renderer-client.ts](../src/terminal-renderer/renderer-client.ts)). [xterm/](../src/terminal-renderer/xterm/) holds what is taken from xterm.js, with its license |
| [src/components/terminal/](../src/components/terminal/) | [TerminalPanel.tsx](../src/components/terminal/TerminalPanel.tsx) picks the terminal a panel gets, [ScreenTerminal.tsx](../src/components/terminal/ScreenTerminal.tsx) is this one, [terminal-input.ts](../src/components/terminal/terminal-input.ts) takes keys, input methods, the mouse and the clipboard                                                                                                                                                                                                                                                                                                                                                                     |

## Screens and frames

- **A row never changes.** `ScreenSource.capture()` turns the emulator's lines into `ScreenRow`s: three words a cell, as xterm.js packs them, plus combined text, underline colors and links where a row has any. A line that did not change keeps the row object it had in the last capture, so comparing two screens is comparing references, and a screen costs only its changed rows.
- **A frame is a function of two screens**, the one the renderer has and the newest: the rows that moved, the cells that differ in the ones that changed, and the modes, cursor, colors and title where they did. `encodeFrame` keeps nothing between frames, so any two screens make a valid one and a frame skipped needs no repair. Styles are numbered within a frame. One in 60 carries a checksum of the whole screen; a renderer whose screen does not match asks for a whole one (`restart`).
- **Lines have numbers** that stay with them as they scroll into the history, so a selection, a search match or the place the user scrolled to stays on its text. Laying lines out again at another width, or a reset, starts a new `generation`, and whatever was kept by number goes.
- **History stays in the host.** A view that scrolls up asks for pages of 100 lines around it ([line-cache.ts](../src/terminal-renderer/line-cache.ts)). Searching, and copying what the worker does not hold, happen in the host, over all of it.

## Pacing

Each subscription has a rate: 60 frames a second for the terminal with the keyboard, 30 for others on screen, 10 for the first 10 seconds after one is hidden, and then 0, as for a window nobody can see. `ScreenStream` sends each subscriber the change from its last screen to the newest one when its turn comes:

- **Settling.** A program writes a frame in pieces. One goes out once the output paused for 1 ms, or has gone on for 4, and while a program holds its screen back with synchronized output, at its end or after a second.
- **Early frames.** The last change of a burst does not wait for its turn: up to three frames go ahead of the rate, earned back at one each 100 ms. This is what makes a key's echo appear at once in a terminal shown at 30 frames a second.
- **Frames in flight.** A subscriber that has not acknowledged enough frames gets no more until it does, and then gets the newest screen, so a slow link lowers the frame rate and never builds a backlog. How many is enough comes from the round trip, measured from acks (`ScreenLink`): its usual length, bounded by the least one lately, which no queue made longer. A subscriber held back is also limited to the pace its acks come at.
- **After a resize.** A program clears the screen and draws it again, with a pause between, which would show as a flash. For 150 ms after a resize a screen that lost much of its text is held back until it has it again, and so is one that a program laid out itself (`isDrawnByProgram`) until the program printed something, since the emulator wraps its lines in the meantime.
- **Coming back.** A renderer says which version it has (`have`) when it subscribes, is shown again or reconnects, and the host keeps the screens a renderer may hold for 30 seconds after it leaves. The next frame is then the change since that one. A reconnecting worker puts its subscriptions in the address of the WebSocket request, so the newest screens come back with the handshake, after one round trip.

Hiding a terminal keeps its screen, still updated, and its canvas in the worker for 10 seconds, so that switching back draws at once; after that only what names it is left, and `ScreenTerminal` drops its elements too. The pointer coming over its tab brings all of it back (`warm`), since a click is likely to follow: screen, elements and picture are then there before the tab is pressed. Holding the modifiers of the shortcuts for the next and the previous tab does the same for the terminals they lead to ([tab-cycling.ts](../src/lib/tab-cycling.ts)).

## When a panel changes size

Text keeps its size and stays in view at every step of a drag, a split or an animation, however far the host is. Two sizes are kept apart for that:

- **What the program has.** `ScreenTerminal` takes it from dockview, which knows at once how large a panel will be when an animation ends. It is sent at most every 50 ms while it changes, and the last one in the first frame that brings no other.
- **What the panel has room for now.** A `ResizeObserver` tells the worker each step (`size`), and `TerminalView` shows the host's screen laid out for it until the host's own has that size: [resize-lines.ts](../src/terminal-screen/xterm/resize-lines.ts) does to streamed rows exactly what the emulator does to its lines, so nothing moves when the host's answer comes. Lines that come back into view when a panel grows are kept by the view: some screens of those that scrolled by, or the host's, asked for once the output pauses, where it printed faster than its screens came.

**Programs that lay out the screen themselves are not wrapped again**: those on the alternate screen, and those that hide the cursor, as agents do that draw on the normal one. Only the program knows its layout at another size, and wrapping its lines breaks boxes, splits words and moves everything, to move again when it redraws. Its screen is cropped, with the cursor's row in view, or has the background around it, until then.

**A canvas on display never changes its size.** The page shows a worker's canvas that grew at its old size for a frame, stretched. Canvases are somewhat larger than their panels, and a panel that needs a larger one, or is now on a display with other pixels, gets it under the one it has. The worker draws both until the page is sure to show the new one (`changeCanvas` in [renderer-client.ts](../src/terminal-renderer/renderer-client.ts)).

A view draws nothing before it was told its size, so a terminal's first picture already fills its panel. Where another window decides the size, it is told `null` and shows the terminal at the size it has there.

## Drawing

- **One device.** The worker makes one WebGPU device, with a canvas context for each panel on screen. Without WebGPU it makes one WebGL2 context for the window, draws all terminals on one canvas, and copies each to its panel's. Handing a canvas to a worker takes the main thread milliseconds, and a canvas drawn on for the first time, or at a new size, is on display only some frames later. So [canvas-pool.ts](../src/terminal-renderer/canvas-pool.ts) makes some while the window is idle, keeps a few that were drawn on once at the sizes in use and at the window's, out of sight in the page, and reuses them.
- **Two lists for a terminal**: its cells, each a glyph and two colors, and its underlines. Only rows that changed are painted again and uploaded, and the shaders place every cell.
- **The glyph atlas** holds each glyph once, as how much of each pixel it covers, and the shader colors it, so text in any color uses one glyph. A canvas draws text a little bolder or thinner by its color, in a few renderings that depend on the platform; [text-ink.ts](../src/terminal-renderer/text-ink.ts) asks the canvas which colors share one, and the atlas keeps a glyph for each in use. Emoji are kept in color. When the atlas is full it starts over.
- **Like xterm.js.** Cell sizes, block and box characters, contrast, underlines, right-to-left order and the selection's blending follow what Loxel's patched xterm.js draws. `goldens.ts` ([TERMINAL_BENCHMARK.md](TERMINAL_BENCHMARK.md#correctness)) compares the two pixel by pixel.
- **When to draw.** The focused terminal, and one that was just shown, are drawn as soon as their frame arrives. The others wait for the display's next frame, which draws them together.

## The main thread

`ScreenTerminal` attaches with `terminal_attach { screens: colors }`, which asks for no output. An answer with a `terminal_state` comes from a host or server that streams no screens, and the panel falls back to xterm.js. Sizes are [described above](#when-a-panel-changes-size).

**It must not lay out the page.** Panels are placed with CSS anchors, so any layout works out the places of all of them again, whatever `contain` says: with 64 on screen that takes a whole frame. Nothing here may write to the DOM as output arrives:

- The hidden textarea that takes the keys moves to the cursor only for a key that may open something there: an input method, the accents of a held letter, the emoji picker.
- The screen's text for screen readers ([screen-mirror.ts](../src/terminal-renderer/screen-mirror.ts)) is in the `aria-label` of an element for each row, which changes nothing that is laid out, and follows once the output pauses.
- Focus moves after the frame's layout (`"soon"` in [panel-focus.ts](../src/lib/panel-focus.ts)).

**Answers to programs.** With xterm.js the window's terminal answers what a program asks (device attributes, cursor position, colors). A streamed terminal has no parser in the window, so the host answers, with the active window's colors (`terminal_colors`, `screen_replies`), for as long as the window in use draws the terminal from its screens. The window in use answers when it runs xterm.js. The host is told with the spawn (`replyColors`), so that it answers what a program asks first, also in a terminal that no window shows yet, and it goes on while no window or no server is there. Each question has one answer: whoever takes over from the host tells it to stop first.

## When something goes wrong

| What                                         | Recovery                                                                                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The GPU device or context is lost            | The worker makes another and draws the screens it has. Given up after five in a minute: panels use xterm.js                                                |
| WebGPU is gone and only WebGL2 is left       | The worker starts over, since a canvas keeps the kind of context it had                                                                                    |
| The GPU process died                         | A worker's frame callbacks never come again. It notices within a second and starts over                                                                    |
| The worker crashed or hangs                  | It answers pings every 2 seconds; after three missing, the window starts another and mounts every terminal on it. Given up after four in a minute          |
| The connection drops, or the server restarts | The worker reconnects at once, then with a backoff, and resumes from the screens it has                                                                    |
| A frame does not fit the renderer's screen   | It asks for a whole one                                                                                                                                    |
| The host is gone                             | As in [TERMINAL_HOST.md](TERMINAL_HOST.md#lifetime); the last screen stays                                                                                 |
| A program ends                               | The stream sends its last screen, and the host keeps it and the history while a view of it is open, and for 30 seconds after, for a window that reconnects |

## Invariants

- The renderer's screen, after each frame it acknowledges, equals the host's at that version.
- A terminal hidden for long is sent nothing, unless the pointer is on its tab, and a window holds no history but what it scrolled to and a few screens beside each terminal on display.
- What a view shows at its panel's size equals what the host will send for that size, unless the program prints or redraws meanwhile.
- No message between host and renderer depends on the one before it having arrived, except a frame on the version it names.
- Everything new in the host's protocol is behind its capability `screens`, so an older host or server works with a newer window, and the reverse.

## Tests

- [screen-differential.test.ts](../src/terminal-host/screen-differential.test.ts): recorded sessions and random output through the host's side and the renderer's, compared with `@xterm/headless` in every cell, mode and color at every frame. `SCREEN_FUZZ` sets how many random ones.
- [screen-stream.test.ts](../src/terminal-host/screen-stream.test.ts): pacing, and a simulation of renderers that subscribe, hide, reconnect and lag at random. `SCREEN_SEEDS` sets how many.
- [resize-lines.test.ts](../src/terminal-host/resize-lines.test.ts): random terminals resized again and again, laid out as the emulator lays them out. `RESIZE_SEEDS` sets how many.
- [terminal-input.dom.test.ts](../src/components/terminal/terminal-input.dom.test.ts), [screen-mirror.dom.test.ts](../src/terminal-renderer/screen-mirror.dom.test.ts) and the tests beside the modules above.
- The real app, drawn pixels, faults and budgets: [TERMINAL_BENCHMARK.md](TERMINAL_BENCHMARK.md).
