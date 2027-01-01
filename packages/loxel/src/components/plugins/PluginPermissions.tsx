import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { type Permissions, describePermissions, permissionWarnings } from "@/plugins/permissions";

/** What a plugin asks for, in plain words. */
export function PluginPermissions({
  asked,
  approved,
}: {
  asked: Permissions;
  /** The last approval, to mark what is new. */
  approved: Permissions | null;
}) {
  const lines = describePermissions(asked, approved);
  const warnings = permissionWarnings(asked);
  return (
    <div className="space-y-2 text-xs">
      {lines.length === 0 ? (
        <p>It asks for no access.</p>
      ) : (
        <ul className="space-y-1.5">
          {lines.map(({ text, isNew }) => (
            <PermissionItem key={text} isNew={isNew && approved !== null}>
              {text}
            </PermissionItem>
          ))}
        </ul>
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

function PermissionItem({ isNew, children }: { isNew: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span aria-hidden className="bg-muted-foreground mt-[7px] size-1 shrink-0 rounded-full" />
      <span className="text-foreground min-w-0 flex-1">
        {children}
        {isNew && (
          <span className="bg-button-primary text-button-primary-foreground ml-1.5 rounded px-1 py-px text-[9px] font-medium">
            New
          </span>
        )}
      </span>
    </li>
  );
}
