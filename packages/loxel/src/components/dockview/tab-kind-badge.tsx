import { cn } from "@/lib/utils";

/**
 * Marks a tab's logo as that of a terminal or a browser page. A file, a page and a running program
 * can all have the same logo (Vite's), and a file's has no badge. Goes in a `relative` parent.
 */
export function TabKindBadge({ kind }: { kind: "terminal" | "browser" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn(
        // `overflow-hidden` and the radius cut the globe's lines off at its edge.
        "absolute -right-1 -bottom-0.75 size-2.25 overflow-hidden",
        kind === "terminal" ? "bg-foreground rounded-xs" : "bg-link rounded-full",
      )}
      data-kind={kind}
      fill="none"
      aria-hidden="true"
    >
      {kind === "terminal" ? (
        <path
          d="m6.5 8 4 4-4 4M12.5 16.5h5"
          className="stroke-background"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        // The badge itself is the globe, which leaves the lines the most room.
        <path d="M12 0a5 12 0 0 0 0 24a5 12 0 0 0 0-24M0 12h24" stroke="white" strokeWidth="2.3" />
      )}
    </svg>
  );
}
