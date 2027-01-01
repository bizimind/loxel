/** The benchmark's control of its terminal host (bench-host.ts): the messages and the client. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { Subprocess } from "bun";
import { z } from "zod";

import { currentHostBuildId } from "../../src/terminal-host/host-build-id";
import {
  hostLogPath,
  hostLogsDir,
  hostRunDir,
  hostSocketDir,
  newHostId,
} from "../../src/terminal-host/host-files";

const PlaySpecSchema = z.object({
  recording: z.string(),
  /** 1 is the recorded speed. */
  speed: z.number().positive(),
  loop: z.boolean(),
  /** The longest pause between two chunks, so that a load has no idle stretches. */
  maxGapMs: z.number().positive().optional(),
  /** Where to start, as a fraction of the recording, so that sessions are not in step. */
  startAt: z.number().min(0).max(1).optional(),
});
export type PlaySpec = z.infer<typeof PlaySpecSchema>;

/**
 * A program that fills its screen with {@link patternLine}s and draws them again after each resize:
 * it clears the screen, and prints the lines a little later, as a slow one does.
 */
const DrawSpecSchema = z.object({
  /** On the alternate screen, or on the normal one with the cursor hidden. */
  isAlternate: z.boolean(),
  /** How long it takes to notice a resize, and then from clearing to having drawn. */
  delayMs: z.number().nonnegative(),
  gapMs: z.number().nonnegative(),
});
export type DrawSpec = z.infer<typeof DrawSpecSchema>;

const IdsSchema = z.array(z.string());
export const HostCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("stats") }),
  z.object({ type: z.literal("play"), ids: IdsSchema, spec: PlaySpecSchema.nullable() }),
  z.object({ type: z.literal("emit"), ids: IdsSchema, data: z.string() }),
  z.object({ type: z.literal("echo"), ids: IdsSchema, on: z.boolean() }),
  z.object({ type: z.literal("resize-reply"), ids: IdsSchema, on: z.boolean() }),
  z.object({ type: z.literal("draw"), ids: IdsSchema, spec: DrawSpecSchema.nullable() }),
  /** What the programs were sent since the last time. */
  z.object({ type: z.literal("take-input"), ids: IdsSchema }),
  z.object({ type: z.literal("screen"), ids: IdsSchema }),
  z.object({ type: z.literal("end"), ids: IdsSchema, exitCode: z.number().int() }),
]);
type HostCommand = z.infer<typeof HostCommandSchema>;

const HostStatsSchema = z.object({
  pid: z.number(),
  /** CPU time the host has used since it started. */
  cpuMs: z.number(),
  rssBytes: z.number(),
  /** The longest time between two 4 ms ticks since the last `stats`. */
  longestTickMs: z.number(),
  sessions: z.record(
    z.string(),
    z.object({
      bytes: z.number(),
      cols: z.number(),
      rows: z.number(),
      /** How often it was given another size, and when last, on the probes' clock. */
      resizes: z.number(),
      resizedAt: z.number(),
    }),
  ),
});
export type HostStats = z.infer<typeof HostStatsSchema>;

/** A session's screen as the host's emulator has it. */
const HostScreenSchema = z.object({ rows: z.array(z.string()), cursor: z.string() });
export type HostScreen = z.infer<typeof HostScreenSchema>;

export class BenchHost {
  private constructor(
    private readonly control: string,
    readonly process: Subprocess,
  ) {}

  /** Start the host for the server of `stateDir`, which must not be running yet. */
  static async start(stateDir: string): Promise<BenchHost> {
    const hostId = newHostId();
    const runDir = hostRunDir(stateDir);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    mkdirSync(hostLogsDir(stateDir), { recursive: true });
    const control = join(runDir, "bench.sock");
    const args = {
      "run-dir": runDir,
      "socket-dir": hostSocketDir(stateDir),
      "host-id": hostId,
      "log-file": hostLogPath(stateDir, hostId),
      "build-id": await currentHostBuildId(),
      control,
    };
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dirname, "bench-host.ts"),
        ...Object.entries(args).flatMap(([name, value]) => [`--${name}`, value]),
      ],
      {
        cwd: join(import.meta.dirname, "../.."),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    const { value } = await child.stdout.getReader().read();
    if (!value) throw new Error("The benchmark's terminal host did not start");
    return new BenchHost(control, child);
  }

  private async send(command: HostCommand): Promise<unknown> {
    const response = await fetch("http://bench/", {
      unix: this.control,
      method: "POST",
      body: JSON.stringify(command),
    });
    if (!response.ok) throw new Error(`The benchmark's host refused ${command.type}`);
    return response.json();
  }

  async stats(): Promise<HostStats> {
    return HostStatsSchema.parse(await this.send({ type: "stats" }));
  }

  /** Wait until every session in `ids` runs. */
  async waitFor(ids: readonly string[], timeoutMs = 60_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const { sessions } = await this.stats();
      const missing = ids.filter((id) => !(id in sessions)).length;
      if (missing === 0) return;
      if (performance.now() > deadline) throw new Error(`${missing} sessions never started`);
      await Bun.sleep(50);
    }
  }

  play(ids: readonly string[], spec: PlaySpec | null): Promise<unknown> {
    return this.send({ type: "play", ids: [...ids], spec });
  }

  /** Print `data`; resolves to when it was, on the probes' clock. */
  async emit(ids: readonly string[], data: string): Promise<number> {
    return z.number().parse(await this.send({ type: "emit", ids: [...ids], data }));
  }

  echo(ids: readonly string[], on: boolean): Promise<unknown> {
    return this.send({ type: "echo", ids: [...ids], on });
  }

  /** Whether the programs answer their nth resize by printing `SIZE <n> END`. */
  resizeReply(ids: readonly string[], on: boolean): Promise<unknown> {
    return this.send({ type: "resize-reply", ids: [...ids], on });
  }

  /** Have the programs draw full screens, or stop. */
  draw(ids: readonly string[], spec: DrawSpec | null): Promise<unknown> {
    return this.send({ type: "draw", ids: [...ids], spec });
  }

  async takeInput(id: string): Promise<string> {
    return z.array(z.string()).parse(await this.send({ type: "take-input", ids: [id] }))[0] ?? "";
  }

  async screens(ids: readonly string[]): Promise<HostScreen[]> {
    return z.array(HostScreenSchema).parse(await this.send({ type: "screen", ids: [...ids] }));
  }

  end(ids: readonly string[], exitCode: number): Promise<unknown> {
    return this.send({ type: "end", ids: [...ids], exitCode });
  }

  async stop(): Promise<void> {
    this.process.kill("SIGTERM");
    await this.process.exited;
  }
}
