/** What a plugin can ask for, whether an approval covers it, and how to say it to the user. */
import { z } from "zod";

import { commandProblem } from "./commands";

/** Names of this machine or the local network, which a plugin must not reach. */
const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|arpa)$/;

/** An exact host name on the internet: no wildcard, IP address or port. */
const HostSchema = z
  .string()
  .max(253)
  .regex(
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/,
    "must be an exact host name, such as api.example.com",
  )
  .refine((host) => !LOCAL_NAME.test(host), "must be a host on the internet");

const CommandSchema = z.array(z.string()).superRefine((command, context) => {
  const problem = commandProblem(command);
  if (problem !== null) context.addIssue({ code: "custom", message: problem });
});

export const READABLE = ["worktrees", "git", "files"] as const;
export type Readable = (typeof READABLE)[number];

export const PermissionsSchema = z.strictObject({
  read: z.array(z.enum(READABLE)).default([]),
  /** Hosts `loxel.request` can reach. */
  hosts: z.array(HostSchema).max(20).default([]),
  /** Hosts `loxel.openLink` can open. */
  links: z.array(HostSchema).max(20).default([]),
  /** Commands `loxel.commands.run` can run, by name. */
  commands: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), CommandSchema).default({}),
});
export type Permissions = z.infer<typeof PermissionsSchema>;

/** Each thing asked for, as text that is the same only for the same thing. */
function grants(permissions: Permissions): Set<string> {
  const { read, hosts, links, commands } = permissions;
  return new Set([
    ...read.map((what) => `read ${what}`),
    ...hosts.map((host) => `host ${host}`),
    ...links.map((host) => `link ${host}`),
    ...Object.entries(commands).map((command) => `command ${JSON.stringify(command)}`),
  ]);
}

/** Whether `approved` has everything `asked` does. */
export function covers(approved: Permissions, asked: Permissions): boolean {
  return grants(asked).isSubsetOf(grants(approved));
}

export function samePermissions(a: Permissions, b: Permissions): boolean {
  return covers(a, b) && covers(b, a);
}

/** What is left of `approved` once a plugin asks for `asked`: what it no longer asks for is gone. */
export function stillAsked(approved: Permissions, asked: Permissions): Permissions {
  const kept = grants(asked);
  const isKept = (grant: string) => kept.has(grant);
  return {
    read: approved.read.filter((what) => isKept(`read ${what}`)),
    hosts: approved.hosts.filter((host) => isKept(`host ${host}`)),
    links: approved.links.filter((host) => isKept(`link ${host}`)),
    commands: Object.fromEntries(
      Object.entries(approved.commands).filter((command) =>
        isKept(`command ${JSON.stringify(command)}`),
      ),
    ),
  };
}

/** One line of the approval question. */
export interface PermissionLine {
  text: string;
  /** Shown exactly as it runs. */
  command?: string;
  /** Not in the last approval. */
  isNew: boolean;
}

const READ_TEXT: Record<Readable, string> = {
  worktrees: "See the names and branches of all your worktrees",
  git: "Read the Git status and history of the worktree it is shown for",
  files: "Read any file in the worktree it is shown for, including secrets such as .env",
};

/** What `asked` lets a plugin do, in plain words. */
export function describePermissions(
  asked: Permissions,
  approved: Permissions | null,
): PermissionLine[] {
  const before = approved ? grants(approved) : new Set<string>();
  const line = (grant: string, text: string, command?: string): PermissionLine => ({
    text,
    ...(command === undefined ? {} : { command }),
    isNew: !before.has(grant),
  });
  return [
    ...asked.read.map((what) => line(`read ${what}`, READ_TEXT[what])),
    ...asked.hosts.map((host) => line(`host ${host}`, `Exchange data with ${host}`)),
    ...asked.links.map((host) =>
      line(`link ${host}`, `Open pages on ${host} in a browser tab when you click`),
    ),
    ...Object.entries(asked.commands).map((entry) =>
      line(
        `command ${JSON.stringify(entry)}`,
        "Run this command in the worktree, signed in as you",
        entry[1].join(" "),
      ),
    ),
  ];
}

/** Combinations that let a plugin send what it reads to someone else. */
export function permissionWarnings({ read, hosts, links, commands }: Permissions): string[] {
  const reads = [
    ...(read.includes("files") ? ["your files"] : []),
    ...(read.includes("git") ? ["your Git history"] : []),
    ...(Object.keys(commands).length > 0 ? ["what its commands print"] : []),
  ];
  if (reads.length === 0) return [];
  const what = new Intl.ListFormat("en").format(reads);
  const list = (names: string[]) => new Intl.ListFormat("en").format(names);
  return [
    ...(hosts.length > 0 ? [`It can read ${what} and send them to ${list(hosts)}.`] : []),
    ...(links.length > 0
      ? [`It can read ${what}, and a link you click could carry some of it to ${list(links)}.`]
      : []),
  ];
}
