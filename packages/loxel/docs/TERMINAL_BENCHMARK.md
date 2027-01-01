# Terminal benchmark

Scripts that drive a hidden Loxel with many terminals, to measure how terminals perform and to check what unit tests cannot: real input, drawn pixels, lost GPUs. They cover both ways of drawing terminals ([TERMINAL_SCREENS.md](TERMINAL_SCREENS.md) and xterm.js), so each can be compared with the other. None of it is part of the app or runs in CI.

```bash
pnpm -C packages/loxel run bench:terminal:check              # every scenario 5 times, against the budgets
pnpm -C packages/loxel run bench:terminal:check --runs 1 --only grid,switch
pnpm -C packages/loxel run bench:terminal:check --path xterm --save-baseline
```

`check.ts` builds the app, runs each scenario in a process of its own, and prints every run of each budget row and their median next to its target and to today's renderer's (`baseline.json`). A row whose median holds but that missed in some run is `unstable`. It fails when a row misses its target in any run or could not be measured. Before each scenario it waits until the machine is on mains power and not busy with other work; `--now` does not.

## How it works

- **The app** is a demo instance ([app.ts](../scripts/bench-terminal/app.ts)) with its window hidden, its own state and a made-up project in a temporary folder. The scripts use instances 3000 to 3099, reach the pages over the DevTools protocol ([cdp.ts](../scripts/bench-terminal/cdp.ts)) and remove everything when they end. A hidden window still draws at the display's rate, which the grid scenario records.
- **The terminal host** is the real one with scripted programs instead of shells ([bench-host.ts](../scripts/bench-terminal/bench-host.ts)), since macOS allows fewer PTYs than the thousand sessions some scenarios open. Programs replay recordings of real agents ([recordings/](../scripts/bench-terminal/recordings/), made in a throwaway project by `record.ts`, which removes names, addresses and paths) or synthetic load ([synthetic.ts](../scripts/bench-terminal/synthetic.ts)).
- **What is measured is what was drawn.** A measurement prints a mark and waits until the renderer draws a screen that holds it. Probes evaluated in the page ([page-probe.ts](../scripts/bench-terminal/page-probe.ts)) and in the worker ([worker-probe.ts](../scripts/bench-terminal/worker-probe.ts)) say when, on one clock.
- **What the user does goes through the real interface.** Tabs are clicked, borders dragged and keys pressed as input events ([panel-user.ts](../scripts/bench-terminal/panel-user.ts), [user-input.ts](../scripts/bench-terminal/user-input.ts)), and a latency starts when the page hears of it.
- **Frames in between count.** [frames.ts](../scripts/bench-terminal/frames.ts) records every frame the window presents while something happens, as a screen share would, in a second hidden window. Terminals print lines of full blocks ([pattern.ts](../scripts/bench-terminal/pattern.ts)) that are read back from the pixels ([frame-reader.ts](../scripts/bench-terminal/frame-reader.ts)), so a frame says how large its text is, which lines it shows and for which width they are wrapped.
- **Distance** is a proxy between the windows and the server that holds bytes for half a round trip each way, with jitter, and can cut connections ([latency-proxy.ts](../scripts/bench-terminal/latency-proxy.ts)).
- **The main thread's work** comes from Chromium's tracing and the CPU profiler ([main-thread.ts](../scripts/bench-terminal/main-thread.ts)). Work the browser does for a terminal has no JavaScript stack to tell it by, so rows about the main thread are also compared with the same page idle, or with empty panels in place of the terminals.

Timed runs take a lock for the whole machine (`~/.cache/loxel-bench.lock`), so two never run at once. Each result notes the machine's load and whether it ran on battery.

## Budgets

[budgets.ts](../scripts/bench-terminal/budgets.ts) is the table: each row's metric, target and unit. The scenarios that fill them are in [scenarios.ts](../scripts/bench-terminal/scenarios.ts) and [run-scenario.ts](../scripts/bench-terminal/run-scenario.ts). `BENCH_SLOW=1` makes what a row measures slower on purpose ([sabotage.ts](../scripts/bench-terminal/sabotage.ts)), to see that the row notices. Do the same by hand with a suite after changing it: break what it checks and see it fail.

## Correctness

| Script                                                       | Checks                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [goldens.ts](../scripts/bench-terminal/goldens.ts)           | Pictures of both renderers at 1x, 1.5x and 2x, in both themes, with bidirectional text on and off. Fails when one differs from xterm.js's by more than was reviewed (`REVIEWED`)                                                                                                                          |
| [interactions.ts](../scripts/bench-terminal/interactions.ts) | Uses both at once through real key, input-method, pointer and clipboard events, and compares what programs receive, what is copied and what is shown                                                                                                                                                      |
| [resizes.ts](../scripts/bench-terminal/resizes.ts)           | Drags borders, splits, closes, moves, maximizes, resizes the window, changes the font size and the display, beside a shell and a full-screen program, near and far, on both GPU paths. In every frame text keeps its size, nothing flashes, and the terminal follows its panel; then it equals the host's |
| [openings.ts](../scripts/bench-terminal/openings.ts)         | Opens terminals with the keyboard, by splitting, from outside with a command, behind another tab, and by starting the app again: each first picture fills its panel                                                                                                                                       |
| [answers.ts](../scripts/bench-terminal/answers.ts)           | Asks everything a program can ask its terminal, focused, hidden, in two windows and in none: one answer each, as xterm.js gives it                                                                                                                                                                        |
| [reading.ts](../scripts/bench-terminal/reading.ts)           | Lines scrolled to stay where they are in every frame while output arrives                                                                                                                                                                                                                                 |
| [lifecycle.ts](../scripts/bench-terminal/lifecycle.ts)       | Switching, moves, maximizing and worktree switches during output, two windows, a killed server, host, worker and GPU process, lost devices, floods, a full glyph atlas; after each, every terminal shows its host's screen                                                                                |
| [soak.ts](../scripts/bench-terminal/soak.ts)                 | 100 busy terminals for 30 minutes with constant switching: screens stay the host's, memory stays flat                                                                                                                                                                                                     |

Run `goldens.ts` and `interactions.ts` after changing how terminals are drawn or take input, `resizes.ts` after changing anything about sizes or canvases, and `lifecycle.ts` after changing how they connect, mount or recover. Most take a minute or two; `resizes.ts` takes one for each of its eight combinations.
