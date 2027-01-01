/**
 * The commands a plugin can declare. Showing a command to the user isn't enough to make it safe:
 * `gh pr list --jq env` prints the user's tokens, and `gh api` can write. So besides the user's
 * approval, a command must be one of the read-only forms here, with only these options.
 */
import { PluginError } from "./plugin-error";

/** In a declared command, the place of the one value a plugin fills in: a positive whole number. */
export const NUMBER_PLACEHOLDER = "{number}";

const JSON_FIELDS = /^[A-Za-z]+(,[A-Za-z]+)*$/;
const LIMIT = /^[1-9]\d{0,2}$/;

interface CommandForm {
  /** Each option allowed, with what its value must look like. Every option takes a value. */
  options: Readonly<Record<string, RegExp>>;
  /** Whether it takes the number of what to show. */
  takesNumber: boolean;
}

const LIST: CommandForm = {
  options: { "--json": JSON_FIELDS, "--limit": LIMIT, "--state": /^(open|closed|merged|all)$/ },
  takesNumber: false,
};
const VIEW: CommandForm = { options: { "--json": JSON_FIELDS }, takesNumber: true };

/** Left out on purpose: `--jq` and `--template` (read the environment), `--web`, `--repo`. */
const READ_ONLY_COMMANDS: Readonly<Record<string, CommandForm>> = {
  "gh pr list": LIST,
  "gh pr view": VIEW,
  "gh issue list": LIST,
  "gh issue view": VIEW,
};

/** Why a plugin can't declare this command, or null when it can. */
export function commandProblem(command: readonly string[]): string | null {
  const name = command.slice(0, 3).join(" ");
  const form = Object.hasOwn(READ_ONLY_COMMANDS, name) ? READ_ONLY_COMMANDS[name] : undefined;
  if (!form) {
    return `"${name}" is not a command plugins can run. These are: ${Object.keys(READ_ONLY_COMMANDS).join(", ")}`;
  }
  const rest = command.slice(3);
  if (form.takesNumber && rest[0] === NUMBER_PLACEHOLDER) rest.shift();
  const seen = new Set<string>();
  while (rest.length > 0) {
    const option = rest.shift()!;
    const value = rest.shift();
    const pattern = Object.hasOwn(form.options, option) ? form.options[option] : undefined;
    if (!pattern) return `"${name}" can't have "${option}"`;
    if (seen.has(option)) return `"${option}" is there twice`;
    if (value === undefined || !pattern.test(value)) return `"${option}" has an invalid value`;
    seen.add(option);
  }
  // Without it gh may write for a terminal instead of for a program.
  return seen.has("--json") ? null : `"${name}" needs --json`;
}

/** The command with the plugin's number in place. Throws if it is missing, or not wanted. */
export function fillCommand(command: readonly string[], number: number | undefined): string[] {
  const wantsNumber = command.includes(NUMBER_PLACEHOLDER);
  if (wantsNumber !== (number !== undefined)) {
    throw new PluginError(
      wantsNumber ? "The command needs a number" : "The command takes no number",
    );
  }
  if (number !== undefined && (!Number.isSafeInteger(number) || number <= 0)) {
    throw new PluginError("The number must be a positive whole number");
  }
  return command.map((part) => (part === NUMBER_PLACEHOLDER ? String(number) : part));
}
