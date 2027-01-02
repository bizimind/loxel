/** What a plugin can ask for, whether an approval covers it, and how to say it to the user. */
import { z } from "zod";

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

/** A program by name, never by path, so the user knows what it is. */
const ProgramSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/, "must be the name of a program, such as gh");

export const READABLE = ["worktrees", "git", "files"] as const;
export type Readable = (typeof READABLE)[number];

export const PermissionsSchema = z.strictObject({
  read: z.array(z.enum(READABLE)).default([]),
  /** Hosts `loxel.request` can reach. */
  hosts: z.array(HostSchema).max(20).default([]),
  /** Hosts `loxel.openLink` can open. */
  links: z.array(HostSchema).max(20).default([]),
  /**
   * Programs `loxel.run` can run, with any arguments. They run outside the sandbox, so this is the
   * one permission that lets a plugin do what the others don't list.
   */
  programs: z.array(ProgramSchema).max(20).default([]),
});
export type Permissions = z.infer<typeof PermissionsSchema>;

/** Each thing asked for, as text that is the same only for the same thing. */
function grants(permissions: Permissions): Set<string> {
  const { read, hosts, links, programs } = permissions;
  return new Set([
    ...read.map((what) => `read ${what}`),
    ...hosts.map((host) => `host ${host}`),
    ...links.map((host) => `link ${host}`),
    ...programs.map((program) => `program ${program}`),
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
    programs: approved.programs.filter((program) => isKept(`program ${program}`)),
  };
}

/** One line of the approval question. */
export interface PermissionLine {
  text: string;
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
  const line = (grant: string, text: string): PermissionLine => ({
    text,
    isNew: !before.has(grant),
  });
  return [
    ...asked.read.map((what) => line(`read ${what}`, READ_TEXT[what])),
    ...asked.hosts.map((host) => line(`host ${host}`, `Exchange data with ${host}`)),
    ...asked.links.map((host) =>
      line(
        `link ${host}`,
        `Open pages on ${host} in a browser tab right after you click or type in the panel`,
      ),
    ),
    ...asked.programs.map((program) =>
      line(`program ${program}`, `Run ${program} on your computer, outside the plugin's sandbox`),
    ),
  ];
}

/** What the user should think about before allowing a plugin. */
export function permissionWarnings({ read, hosts, links, programs }: Permissions): string[] {
  const list = (names: string[]) => new Intl.ListFormat("en").format(names);
  // This covers whatever the other combinations could do.
  if (programs.length > 0) {
    return [
      `With ${list(programs)}, this plugin can do anything you can do with it, such as reading, changing or sending your data. Allow it only if you trust the plugin.`,
    ];
  }
  const reads = [
    ...(read.includes("files") ? ["your files"] : []),
    ...(read.includes("git") ? ["your Git history"] : []),
  ];
  if (reads.length === 0) return [];
  const what = list(reads);
  return [
    ...(hosts.length > 0 ? [`It can read ${what} and send them to ${list(hosts)}.`] : []),
    ...(links.length > 0
      ? [`It can read ${what}, and a link it opens could carry some of it to ${list(links)}.`]
      : []),
  ];
}
