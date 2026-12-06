/**
 * Leading argv flag that tells `loxel-server` to run as the terminal host. Kept in a zero-import
 * module so `src/server/index.ts` loads nothing before role dispatch.
 */
export const TERMINAL_HOST_FLAG = "--loxel-terminal-host";
