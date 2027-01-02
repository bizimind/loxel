import type { PluginTheme } from "@/plugins/plugin-state";

/** Loxel's CSS variable for each value a plugin's page gets as `--loxel-<name>`. */
const VARIABLES: Record<string, string> = {
  background: "--editor-surface",
  foreground: "--foreground",
  muted: "--muted",
  "muted-foreground": "--muted-foreground",
  border: "--border",
  link: "--link",
  primary: "--button-primary",
  "primary-foreground": "--button-primary-foreground",
  success: "--diff-add-text",
  warning: "--warning",
  danger: "--destructive",
  ring: "--ring",
};

/** The window's theme as it is now, for plugin pages. */
export function readPluginTheme(): PluginTheme {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const values = Object.fromEntries(
    Object.entries(VARIABLES).map(([name, variable]) => [
      name,
      styles.getPropertyValue(variable).trim(),
    ]),
  );
  return {
    type: root.classList.contains("dark") ? "dark" : "light",
    values: { ...values, font: getComputedStyle(document.body).fontFamily },
  };
}
