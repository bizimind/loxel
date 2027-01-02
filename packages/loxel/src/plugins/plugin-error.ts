/** An error whose message a plugin may see. */
export class PluginError extends Error {}

/**
 * What to tell a plugin about `error`. Anything unexpected stays vague, since the message of a file
 * system error holds an absolute path, and so the user's name.
 */
export function pluginErrorMessage(error: unknown): string {
  return error instanceof PluginError ? error.message : "Loxel could not do this";
}
