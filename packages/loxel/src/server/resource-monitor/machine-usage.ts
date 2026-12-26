/** CPU and memory of the whole computer. */
import { readFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";

import type { MachineUsage } from "@/api/resource-usage-model";

/** CPU time of all cores since the computer started, in ms. */
export interface CpuTimes {
  busy: number;
  total: number;
}

export function readCpuTimes(): CpuTimes {
  const times = { busy: 0, total: 0 };
  for (const { times: core } of cpus()) {
    const busy = core.user + core.nice + core.sys + core.irq;
    times.busy += busy;
    times.total += busy + core.idle;
  }
  return times;
}

type MemoryUse = Pick<MachineUsage, "memoryUsedBytes" | "swapUsedBytes">;

/** Memory in use as Activity Monitor counts it. Cached files are not included. */
export function parseMacMemoryUsed(vmStat: string): number | null {
  const [, pageSize] = /page size of (\d+) bytes/.exec(vmStat) ?? [];
  const pages = (label: string) => {
    const [, count] = new RegExp(String.raw`^${label}:\s+(\d+)\.$`, "m").exec(vmStat) ?? [];
    return Number(count);
  };
  const used =
    pages("Anonymous pages") -
    pages("Pages purgeable") +
    pages("Pages wired down") +
    pages("Pages occupied by compressor");
  return Number.isFinite(used) && pageSize ? used * Number(pageSize) : null;
}

/** Parses `total = 2048.00M  used = 1290.12M  free = ...`. */
export function parseMacSwapUsed(swapUsage: string): number | null {
  const [, used] = /used = ([\d.]+)M/.exec(swapUsage) ?? [];
  return used === undefined ? null : Number(used) * 1024 * 1024;
}

export function parseLinuxMemoryUse(meminfo: string): MemoryUse {
  const bytes = (field: string) => {
    const [, kilobytes] = new RegExp(String.raw`^${field}:\s+(\d+) kB$`, "m").exec(meminfo) ?? [];
    return Number(kilobytes) * 1024;
  };
  const known = (value: number) => (Number.isFinite(value) ? value : null);
  return {
    memoryUsedBytes: known(bytes("MemTotal") - bytes("MemAvailable")),
    swapUsedBytes: known(bytes("SwapTotal") - bytes("SwapFree")),
  };
}

async function output(command: string[]): Promise<string> {
  const proc = Bun.spawn(command, { stdin: "ignore", stderr: "ignore" });
  return new Response(proc.stdout).text();
}

async function readMemoryUse(): Promise<MemoryUse> {
  if (process.platform !== "darwin") {
    return parseLinuxMemoryUse(await readFile("/proc/meminfo", "utf8"));
  }
  const [vmStat, swapUsage] = await Promise.all([
    output(["/usr/bin/vm_stat"]),
    output(["/usr/sbin/sysctl", "-n", "vm.swapusage"]),
  ]);
  return {
    memoryUsedBytes: parseMacMemoryUsed(vmStat),
    swapUsedBytes: parseMacSwapUsed(swapUsage),
  };
}

/** The CPU use is the average since `previous`. */
export async function readMachineUsage(
  now: CpuTimes,
  previous: CpuTimes | null,
): Promise<MachineUsage> {
  const elapsed = previous ? now.total - previous.total : 0;
  return {
    cpuPercent: previous && elapsed > 0 ? ((now.busy - previous.busy) / elapsed) * 100 : null,
    cores: cpus().length,
    memoryTotalBytes: totalmem(),
    ...(await readMemoryUse()),
  };
}
