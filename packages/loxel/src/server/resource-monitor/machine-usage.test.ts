import { expect, test } from "bun:test";

import { parseLinuxMemoryUse, parseMacMemoryUsed, parseMacSwapUsed } from "./machine-usage";

test("counts apps', wired and compressed memory on macOS", () => {
  const vmStat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   100.
Anonymous pages:                               50.
Pages purgeable:                                5.
Pages wired down:                              20.
Pages occupied by compressor:                  10.
`;
  expect(parseMacMemoryUsed(vmStat)).toBe(75 * 16_384);
  expect(parseMacMemoryUsed("")).toBeNull();
});

test("reads the swap used on macOS", () => {
  expect(parseMacSwapUsed("total = 2048.00M  used = 1536.50M  free = 511.50M  (encrypted)")).toBe(
    1536.5 * 1024 ** 2,
  );
});

test("reads memory and swap used on Linux", () => {
  const meminfo =
    "MemTotal:  1000 kB\nMemAvailable:  400 kB\nSwapTotal:  100 kB\nSwapFree:  70 kB\n";
  expect(parseLinuxMemoryUse(meminfo)).toEqual({
    memoryUsedBytes: 600 * 1024,
    swapUsedBytes: 30 * 1024,
  });
});
