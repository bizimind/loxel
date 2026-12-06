/**
 * Leading argv flag that tells `loxel-server` to run as the `loxel` CLI. Kept in a zero-import
 * module so `src/server/index.ts` and `scripts/build-server.ts` load nothing before role dispatch.
 */
export const LOXEL_CLI_FLAG = "--loxel-cli";
