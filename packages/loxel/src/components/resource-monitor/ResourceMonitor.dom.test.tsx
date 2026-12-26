import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { ProcessIdentity, ProcessOwner } from "@/api/resource-usage-model";
import type { ServerId } from "@/api/worktree-ref";
import type { MonitorTab } from "@/lib/resource-tree";
import type { MonitorUsage } from "@/queries/use-resource-usage";

const TAB: MonitorTab = {
  worktreePath: "/w/task",
  windowId: "w",
  id: "terminal-t1",
  title: "claude",
  group: "terminals",
  terminalId: "t1",
};
const FILE_TAB: MonitorTab = {
  worktreePath: "/w/task",
  windowId: "w",
  id: "file",
  title: "a.ts",
  group: "editors",
  language: "typescript",
};

function proc(pid: number, parent: number | null, name: string, cpuPercent: number) {
  const owner: ProcessOwner = { kind: "terminal", terminalId: "t1" };
  return {
    pid,
    started: 1,
    parent,
    name,
    command: name,
    owner,
    cpuPercent,
    finishedCpuPercent: 0,
    memoryBytes: 1024 ** 2,
    disk: { read: 0, written: pid * 1024 ** 2 },
  };
}

const usage: MonitorUsage = {
  pages: [],
  machine: {
    cpuPercent: 40,
    cores: 10,
    memoryUsedBytes: 1024 ** 3,
    memoryTotalBytes: 2 * 1024 ** 3,
    swapUsedBytes: 0,
  },
  processes: [
    proc(1, null, "zsh", 0),
    proc(2, 1, "claude", 2),
    proc(3, 2, "bun", 150),
    {
      ...proc(9, null, "tsc", 5),
      owner: { kind: "languageServer", name: "ts-lsp", worktreePath: "/w/task" },
    },
  ],
  terminals: [
    {
      id: "t1",
      worktreePath: "/w/task",
      windowId: "w",
      isShown: true,
      lastActiveAt: Date.now(),
      isFrozen: false,
    },
  ],
  tools: [],
};

const endProcesses = mock((_server: ServerId, _processes: readonly ProcessIdentity[]) =>
  Promise.resolve({ ending: 1 }),
);
const restartLanguageServer = mock(
  (_server: ServerId, _name: string, _worktreePath: string | null) =>
    Promise.resolve({ ok: true as const }),
);
const setTerminalFrozen = mock((_server: ServerId, _id: string, _isFrozen: boolean) =>
  Promise.resolve({ ok: true as const }),
);
const refetch = mock(() => Promise.resolve());
const closeTabsNow = mock((_worktree: unknown, _ids: readonly string[]) => Promise.resolve());
const goToTab = mock(() => Promise.resolve("shown" as const));

mock.module("@/lib/window-id", () => ({ WINDOW_ID: "w", IS_FIRST_WINDOW: true }));
/** What the next render finds, in place of a refresh. */
let current = usage;
let tabs = [TAB, FILE_TAB];
mock.module("@/queries/use-resource-usage", () => ({
  useResourceUsage: () => ({ data: current, error: null, refetch }),
  useMonitorTabs: () => tabs,
}));
mock.module("@/lib/tabs-command", () => ({ goToTab, closeTabsNow }));
mock.module("@/components/dockview/change-center-layout", () => ({
  inOrder: (run: () => unknown) => run(),
}));
mock.module("./use-resource-names", () => ({ useResourceNames: () => names }));
const names = {
  worktree: () => ({
    projectId: "p",
    project: "Repo",
    label: "Task",
    projectAvatar: { kind: "project", id: "p", name: "Repo" },
    avatar: { kind: "worktree", name: "task" },
  }),
  languageServer: () => ({ name: "TypeScript", languageIds: ["typescript"] }),
};

const api = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...api,
  endProcesses,
  restartLanguageServer,
  setTerminalFrozen,
}));

const { ResourceMonitor } = await import("./ResourceMonitor");
const { useUIStore } = await import("@/store/ui");
const { ConfirmDialogHost } = await import("@/components/ui/confirm-dialog-host");

const onLeave = mock(() => {});

const monitor = () => (
  <QueryClientProvider client={new QueryClient()}>
    <ResourceMonitor onLeave={onLeave} />
    <ConfirmDialogHost />
  </QueryClientProvider>
);

let rerender: ReturnType<typeof render>["rerender"];

beforeEach(() => {
  current = usage;
  tabs = [TAB, FILE_TAB];
  ({ rerender } = render(monitor()));
});

afterEach(() => {
  cleanup();
  endProcesses.mockClear();
  restartLanguageServer.mockClear();
  setTerminalFrozen.mockClear();
  refetch.mockClear();
  closeTabsNow.mockClear();
  goToTab.mockClear();
  onLeave.mockClear();
  act(() => {
    useUIStore.setState({ resourceMonitorGroups: {}, resourceMonitorShown: {} });
  });
});

const bodyRows = () => screen.getAllByRole("row").slice(1);
const rowOf = (label: string) => {
  const row = bodyRows().find((candidate) => candidate.textContent?.startsWith(label));
  if (!row) throw new Error(`No row ${label}`);
  return row;
};
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .slice(1, 3)
    .map((cell) => cell.textContent);

/** Choose `item` in the menu of the row that starts with `label`. */
async function choose(label: string, item: string) {
  fireEvent.contextMenu(rowOf(label));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("ResourceMonitor", () => {
  test("shows the total, and the own use only where it differs", () => {
    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers.slice(0, 4)).toEqual(["Name", "CPU", "Memory", "Linked to"]);
    expect(cells(rowOf("claude"))).toEqual(["0%152%", "1 MB3 MB"]);
    expect(cells(rowOf("Task"))).toEqual(["157%", "4 MB"]);
    expect(cells(rowOf("TypeScript"))).toEqual(["5.0%", "1 MB"]);
  });

  test("freezes a terminal from its menu, and says that it is frozen", async () => {
    expect(rowOf("claude").textContent).not.toContain("Frozen");
    await choose("claude", "Freeze");
    expect(setTerminalFrozen.mock.calls[0]?.slice(1)).toEqual(["t1", true]);
    await waitFor(() => expect(refetch).toHaveBeenCalled());

    current = { ...usage, terminals: usage.terminals.map((t) => ({ ...t, isFrozen: true })) };
    rerender(monitor());
    expect(rowOf("claude").textContent).toContain("Frozen");
    await choose("claude", "Resume");
    expect(setTerminalFrozen.mock.calls[1]?.slice(1)).toEqual(["t1", false]);
  });

  test("shows how often a tool ran, with git's subcommands in the tooltip", () => {
    const tool = { name: "git", worktreePath: "/w/task", runs: 5, cpuPercent: 3 };
    const commands = [
      { name: "status", runs: 4 },
      { name: "log", runs: 1 },
    ];
    current = { ...usage, tools: [{ ...tool, commands }] };
    rerender(monitor());
    expect(rowOf("git").textContent).toContain("5 runs in the last minute");
    expect(screen.getByText("5 runs in the last minute").title).toBe("status: 4\nlog: 1");
    expect(cells(rowOf("git"))[0]).toBe("3.0%");
  });

  test("offers to freeze whole terminals only", () => {
    fireEvent.click(within(rowOf("claude")).getByRole("button", { name: "Expand claude" }));
    fireEvent.contextMenu(bodyRows().findLast((row) => row.textContent?.startsWith("claude"))!);
    expect(screen.queryByRole("menuitem", { name: "Copy Process ID" })).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Freeze" })).toBeNull();
  });

  test("sorts by own use from the header's menu, and by the total on a click", async () => {
    const header = screen.getByRole("columnheader", { name: /^CPU|CPU$/ });
    fireEvent.contextMenu(header);
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Sort by own" }));
    await waitFor(() => expect(header.textContent).toBe("CPU (own)"));
    const inTask = () =>
      bodyRows().flatMap((row) => /^(claude|TypeScript)/.exec(row.textContent ?? "")?.[0] ?? []);
    expect(inTask()).toEqual(["TypeScript", "claude"]);
    fireEvent.click(within(header).getByRole("button", { name: "CPU (own)" }));
    expect(header.textContent).toBe("CPU");
    expect(inTask()).toEqual(["claude", "TypeScript"]);
  });

  const headers = () =>
    screen.getAllByRole("columnheader").map((header) => header.textContent?.trim());
  const sortOf = (name: RegExp) =>
    screen.getByRole("columnheader", { name }).getAttribute("aria-sort");
  const openColumnMenu = async (name: RegExp) => {
    fireEvent.contextMenu(screen.getByRole("columnheader", { name }));
    await screen.findByRole("menu");
  };
  const toggleColumn = (name: string) =>
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name }));

  test("shows and hides columns from any header's menu, and remembers them", async () => {
    expect(headers()).toEqual(["Name", "CPU", "Memory", "Linked to"]);
    await openColumnMenu(/^Name/);
    const items = screen
      .getAllByRole("menuitemcheckbox")
      .map((item) => [item.textContent, item.getAttribute("aria-checked")]);
    // The name has no item, because it is always shown.
    expect(items.slice(-4)).toEqual([
      ["CPU", "true"],
      ["Memory", "true"],
      ["Disk", "false"],
      ["Linked to", "true"],
    ]);
    toggleColumn("Disk");
    expect(headers()).toEqual(["Name", "CPU", "Memory", "Disk", "Linked to"]);
    // The menu stays open to change more.
    toggleColumn("Memory");
    toggleColumn("Linked to");
    expect(headers()).toEqual(["Name", "CPU", "Disk"]);
    cleanup();
    render(monitor());
    expect(headers()).toEqual(["Name", "CPU", "Disk"]);
    expect(within(rowOf("claude")).getAllByRole("cell")).toHaveLength(3);
  });

  test("sorts by a column that is shown when the one it sorted by is hidden", async () => {
    await openColumnMenu(/^Name/);
    toggleColumn("CPU");
    expect(sortOf(/Memory$/)).toBe("descending");
    toggleColumn("Memory");
    expect(headers()).toEqual(["Name", "Linked to"]);
    expect(sortOf(/^Name/)).toBe("ascending");
    toggleColumn("CPU");
    expect(sortOf(/CPU$/)).toBe("descending");
  });

  test("shows reads and writes together, and apart in the tooltip", () => {
    act(() => useUIStore.getState().setResourceMonitorShown("disk", true));
    const disk = () => within(rowOf("claude")).getAllByRole("cell")[3]!;
    expect(disk().textContent).toBe("1 MB/s6 MB/s");
    expect(disk().title).toBe("Total 6 MB/s, own 1 MB/s\nRead 0 KB/s, written 6 MB/s");
    // One that is not measured yet, and one that cannot be read.
    const shell = usage.processes[0]!;
    current = {
      ...usage,
      processes: [{ ...shell, cpuPercent: null, finishedCpuPercent: null, disk: null }],
    };
    rerender(monitor());
    expect(disk().textContent).toBe("…");
    current = { ...usage, processes: [{ ...shell, disk: null }] };
    rerender(monitor());
    expect(disk().textContent).toBe("–");
  });

  test("counts finished commands in the total, and says so in the tooltip", () => {
    const [shell, claude] = usage.processes;
    current = { ...usage, processes: [shell!, { ...claude!, finishedCpuPercent: 40 }] };
    rerender(monitor());
    const cpu = within(rowOf("claude")).getAllByRole("cell")[1]!;
    expect(cpu.textContent).toBe("0%42%");
    expect(cpu.title).toBe("Total 42%, own 0%\n40% from commands that have ended");
  });

  test("shows Loxel's share of the whole computer", () => {
    // 157% of one core is 15.7% of ten.
    expect(screen.getByTitle("157% of one core, as in the table").textContent).toBe("Loxel 16%");
    expect(screen.getByText("40%").parentElement?.textContent).toBe("40% of 10 cores");
    expect(screen.getByText("1 GB").parentElement?.textContent).toBe("1 GB of 2 GB");
  });

  test("resizes a column by its left edge, and resets it on a double click", () => {
    const header = screen.getByRole("columnheader", { name: /Memory$/ });
    const handle = header.querySelector(".cursor-col-resize")!;
    const width = () => document.querySelectorAll<HTMLElement>("col")[2]!.style.width;
    const initial = Number.parseInt(width(), 10);
    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 460 });
    expect(width()).toBe(`${initial + 40}px`);
    fireEvent.mouseMove(document, { clientX: 900 });
    expect(Number.parseInt(width(), 10)).toBeGreaterThan(50);
    fireEvent.mouseUp(document);
    fireEvent.mouseMove(document, { clientX: 100 });
    expect(Number.parseInt(width(), 10)).toBeLessThan(initial);
    // The drag did not sort.
    expect(header.getAttribute("aria-sort")).toBeNull();
    fireEvent.doubleClick(handle);
    expect(width()).toBe(`${initial}px`);
  });

  test("opens a terminal down to what runs in it", () => {
    expect(bodyRows().some((row) => row.textContent?.startsWith("bun"))).toBe(false);
    fireEvent.click(within(rowOf("claude")).getByRole("button", { name: "Expand claude" }));
    const inner = bodyRows().filter((row) => row.textContent?.startsWith("claude"))[1];
    fireEvent.click(within(inner!).getByRole("button", { name: "Expand claude" }));
    expect(cells(rowOf("bun"))).toEqual(["150%", "1 MB"]);
  });

  test("lists every process, the heaviest itself first", () => {
    fireEvent.click(screen.getByRole("button", { name: "All Processes" }));
    expect(bodyRows()[0]?.textContent).toStartWith("bunTask › claude");
    // The tree keeps its own order.
    fireEvent.click(screen.getByRole("button", { name: "By Worktree" }));
    expect(screen.getByRole("columnheader", { name: /CPU$/ }).textContent).toBe("CPU");
  });

  test("opens a row on a click anywhere on it", () => {
    expect(bodyRows().filter((row) => row.textContent?.startsWith("claude"))).toHaveLength(1);
    fireEvent.click(within(rowOf("claude")).getAllByRole("cell")[1]!);
    expect(bodyRows().filter((row) => row.textContent?.startsWith("claude"))).toHaveLength(2);
  });

  test("filters by name and opens the rows above a match", () => {
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "BUN" } });
    expect(cells(rowOf("bun"))[0]).toBe("150%");
    expect(bodyRows().some((row) => row.textContent?.startsWith("TypeScript"))).toBe(false);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "cargo" } });
    expect(screen.getByText("Nothing matches “cargo”.")).toBeTruthy();
  });

  test("shows only the groups the user picks, and remembers them", async () => {
    const terminals = () => bodyRows().some((row) => row.textContent?.startsWith("claude"));
    const server = () => bodyRows().some((row) => row.textContent?.startsWith("TypeScript"));
    expect([terminals(), server()]).toEqual([true, true]);
    fireEvent.click(screen.getByRole("button", { name: /^Show/ }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Language Servers" }));
    expect([terminals(), server()]).toEqual([true, false]);
    // The menu stays open to pick more.
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Terminals" }));
    expect(terminals()).toBe(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Only Terminals" }));
    // Nothing is left that has links.
    expect(screen.queryByRole("columnheader", { name: "Linked to" })).toBeNull();
    expect([terminals(), server()]).toEqual([true, false]);
    cleanup();
    render(monitor());
    expect([terminals(), server()]).toEqual([true, false]);
  });

  test("keeps rows in place under the pointer, those opened since too", () => {
    const bun = { ...proc(4, 2, "node", 10) };
    current = { ...usage, processes: [...usage.processes, bun] };
    rerender(monitor());
    fireEvent.pointerEnter(rowOf("claude").closest("tbody")!);
    fireEvent.click(within(rowOf("claude")).getByRole("button", { name: "Expand claude" }));
    const inner = bodyRows().filter((row) => row.textContent?.startsWith("claude"))[1];
    fireEvent.click(within(inner!).getByRole("button", { name: "Expand claude" }));
    const order = () =>
      bodyRows().flatMap((row) => /^(bun|node|git)/.exec(row.textContent ?? "")?.[0] ?? []);
    expect(order()).toEqual(["bun", "node"]);

    // `node` is the heaviest now, and `git` came.
    current = {
      ...usage,
      processes: [...usage.processes, { ...bun, cpuPercent: 900 }, { ...proc(5, 2, "git", 800) }],
    };
    rerender(monitor());
    expect(order()).toEqual(["bun", "node", "git"]);

    fireEvent.pointerLeave(rowOf("bun").closest("tbody")!);
    expect(order()).toEqual(["node", "git", "bun"]);
  });

  test("ends a process once the user agrees", async () => {
    fireEvent.click(screen.getByRole("button", { name: "All Processes" }));
    await choose("bun", "End Process…");
    expect(endProcesses).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "End Process", hidden: true }));
    await waitFor(() => expect(endProcesses).toHaveBeenCalledTimes(1));
    expect(endProcesses.mock.calls[0]?.slice(1)).toEqual([[{ pid: 3, started: 1 }]]);
  });

  test("says so when a process could not be ended", async () => {
    endProcesses.mockResolvedValueOnce({ ending: 0 });
    fireEvent.click(screen.getByRole("button", { name: "All Processes" }));
    await choose("bun", "End Process…");
    fireEvent.click(await screen.findByRole("button", { name: "End Process", hidden: true }));
    expect((await screen.findByRole("alert")).textContent).toContain("bun was not ended");
  });

  test("closes a terminal's tab once the user agrees", async () => {
    await choose("claude", "Close Terminal…");
    expect(closeTabsNow).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Close Terminal", hidden: true }));
    await waitFor(() => expect(closeTabsNow).toHaveBeenCalledTimes(1));
    expect(closeTabsNow.mock.calls[0]?.[1]).toEqual(["terminal-t1"]);
  });

  test("goes to a tab from its row's menu", async () => {
    await choose("claude", "Go to Tab");
    await waitFor(() => expect(goToTab).toHaveBeenCalledTimes(1));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  test("copies a process's whole command", async () => {
    const command = `bun ${"x".repeat(2000)}`;
    current = {
      ...usage,
      processes: usage.processes.map((process) =>
        process.pid === 3 ? { ...process, command } : process,
      ),
    };
    rerender(monitor());
    const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    fireEvent.click(screen.getByRole("button", { name: "All Processes" }));
    await choose("bun", "Copy Command");
    expect(writeText).toHaveBeenCalledWith(command);
    writeText.mockRestore();
  });

  test("lists browser pages with their numbers, and links those that share a process", async () => {
    const app = (pid: number, cpu: number) => ({
      ...proc(pid, null, "Loxel Helper", cpu),
      owner: { kind: "loxel" as const, part: "app" as const },
    });
    const page = (id: number, pids: number[]) => ({
      webContentsId: id,
      worktreePath: "/w/task",
      pids,
      tab: { windowId: "w", id: `browser-${id}`, title: `Page ${id}` },
    });
    current = {
      ...usage,
      processes: [...usage.processes, app(20, 30), app(21, 40)],
      pages: [page(1, [20]), page(2, [21]), page(3, [21])],
    };
    rerender(monitor());
    expect(cells(rowOf("Page 1"))).toEqual(["30%", "1 MB"]);
    expect(cells(rowOf("Page 2"))).toEqual(["–", "–"]);
    expect(rowOf("Page 2").textContent).toContain("Shared by 2 pages");
    expect(cells(rowOf("Shared by 2 pages"))).toEqual(["40%", "1 MB"]);
    fireEvent.contextMenu(rowOf("Page 1"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Go to Tab"]);
    fireEvent.click(items[0]!);
    await waitFor(() => expect(goToTab).toHaveBeenCalledTimes(1));
  });

  test("only freezes a terminal that only another window has open, and has no menu for a worktree", () => {
    cleanup();
    tabs = [];
    render(monitor());
    fireEvent.contextMenu(rowOf("Task"));
    expect(screen.queryByRole("menuitem")).toBeNull();
    fireEvent.contextMenu(rowOf("Terminal"));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Freeze"]);
  });

  test("says when an idle terminal was last active, and sorts by it from the name's menu", async () => {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    current = { ...usage, terminals: [{ ...usage.terminals[0]!, lastActiveAt: dayAgo }] };
    rerender(monitor());
    expect(rowOf("claude").textContent).toContain("a day ago");
    const header = screen.getByRole("columnheader", { name: /^Name/ });
    fireEvent.contextMenu(header);
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Sort by last active" }));
    await waitFor(() => expect(header.textContent).toBe("Name (last active)"));
  });

  test("restarts a worktree's language server once the user agrees", async () => {
    await choose("TypeScript", "Restart…");
    fireEvent.click(await screen.findByRole("button", { name: "Restart", hidden: true }));
    await waitFor(() => expect(restartLanguageServer).toHaveBeenCalledTimes(1));
    expect(restartLanguageServer.mock.calls[0]?.slice(1)).toEqual(["ts-lsp", "/w/task"]);
  });

  test("goes to a tab from the tag of a server that works for it", async () => {
    await act(async () => {
      fireEvent.click(within(rowOf("TypeScript")).getByRole("button", { name: "a.ts" }));
    });
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(goToTab).toHaveBeenCalledTimes(1);
  });
});
