/**
 * Recorded terminal sessions: what a program wrote to its PTY, with timing. A recording is a text
 * file, so it can be read for personal data before it is committed: a header line, then one
 * `[milliseconds since the start, output]` line per chunk.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

export const RECORDINGS_DIR = join(import.meta.dirname, "recordings");
const EXTENSION = ".jsonl";

const HeaderSchema = z.object({
  /** What was recorded. */
  title: z.string(),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  /** Whether it is an agent's full-screen interface or plain output. */
  kind: z.enum(["agent", "output"]),
});
export type RecordingHeader = z.infer<typeof HeaderSchema>;
const ChunkSchema = z.tuple([z.number().nonnegative(), z.string()]);

export interface RecordedChunk {
  /** Milliseconds since the recording started. */
  at: number;
  data: Uint8Array;
}

export interface Recording extends RecordingHeader {
  name: string;
  chunks: RecordedChunk[];
  durationMs: number;
  bytes: number;
}

const textEncoder = new TextEncoder();

export function parseRecording(name: string, text: string): Recording {
  const [header = "", ...lines] = text.trimEnd().split("\n");
  const chunks = lines.map((line) => {
    const [at, output] = ChunkSchema.parse(JSON.parse(line));
    return { at, data: textEncoder.encode(output) };
  });
  return {
    ...HeaderSchema.parse(JSON.parse(header)),
    name,
    chunks,
    durationMs: chunks.at(-1)?.at ?? 0,
    bytes: chunks.reduce((sum, { data }) => sum + data.byteLength, 0),
  };
}

export function formatRecording(
  header: RecordingHeader,
  chunks: readonly (readonly [number, string])[],
): string {
  return `${[header, ...chunks].map((line) => JSON.stringify(line)).join("\n")}\n`;
}

export function loadRecordings(): Recording[] {
  return readdirSync(RECORDINGS_DIR)
    .filter((file) => file.endsWith(EXTENSION))
    .toSorted()
    .map((file) =>
      parseRecording(
        file.slice(0, -EXTENSION.length),
        readFileSync(join(RECORDINGS_DIR, file), "utf8"),
      ),
    );
}

export const recordingPath = (name: string): string => join(RECORDINGS_DIR, `${name}${EXTENSION}`);
