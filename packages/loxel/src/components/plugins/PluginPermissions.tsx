import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { type Permissions, describePermissions, permissionWarnings } from "@/plugins/permissions";

/** What a plugin asks for, in plain words, with its commands exactly as they run. */
export function PluginPermissions({
  asked,
  approved,
}: {
  asked: Permissions;
  /** The last approval, to mark what is new. */
  approved: Permissions | null;
}) {
  const lines = describePermissions(asked, approved);
  const commands = lines.filter((line) => line.isCommand);
  const warnings = permissionWarnings(asked);
  const hasNumber = Object.values(asked.commands).some((command) => command.includes("{number}"));
  return (
    <div className="space-y-2 text-xs">
      {lines.length === 0 ? (
        <p>It asks for no access.</p>
      ) : (
        <ul className="space-y-1.5">
          {lines
            .filter((line) => !line.isCommand)
            .map(({ text, isNew }) => (
              <PermissionItem key={text} isNew={isNew && approved !== null}>
                {text}
              </PermissionItem>
            ))}
          {commands.length > 0 && (
            <PermissionItem>
              Run these commands in the worktree, signed in as you
              {commands.map(({ text, isNew }) => (
                <code
                  key={text}
                  className="bg-muted mt-1 block rounded px-2 py-1 font-mono text-[11px] break-words"
                >
                  {text}
                  {isNew && approved !== null && <NewBadge />}
                </code>
              ))}
            </PermissionItem>
          )}
        </ul>
      )}
      {hasNumber && (
        <p>
          <code className="font-mono">{"{number}"}</code> is a number the plugin fills in. It can
          change nothing else in a command.
        </p>
      )}
      {warnings.map((warning) => (
        <p key={warning} className="text-warning flex items-start gap-1.5">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
          {warning}
        </p>
      ))}
    </div>
  );
}

function PermissionItem({ isNew = false, children }: { isNew?: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span aria-hidden className="bg-muted-foreground mt-[7px] size-1 shrink-0 rounded-full" />
      <span className="text-foreground min-w-0 flex-1">
        {children}
        {isNew && <NewBadge />}
      </span>
    </li>
  );
}

function NewBadge() {
  return (
    <span className="bg-button-primary text-button-primary-foreground ml-1.5 rounded px-1 py-px font-sans text-[9px] font-medium">
      New
    </span>
  );
}
