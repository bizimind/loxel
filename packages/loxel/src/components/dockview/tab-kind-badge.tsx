import { cn } from "@/lib/utils";

/**
 * Marks a tab's logo as that of a terminal or a browser page. A file, a page and a running program
 * can all have the same logo (Vite's), and a file's has no badge. Goes in a `relative` parent.
 * A page's is on the left: sites draw a status in the right corners of their favicon, as GitHub does
 * for a pull request's checks.
 */
export function TabKindBadge({ kind }: { kind: "terminal" | "browser" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn(
        "absolute -bottom-0.75 size-2.25",
        kind === "terminal" ? "bg-foreground -right-1 rounded-xs" : "bg-link -left-1 rounded-full",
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
        <>
          <circle cx="12" cy="12" r="9.4" fill="white" />
          <path
            d="M12 2.6a4 9.4 0 0 0 0 18.8a4 9.4 0 0 0 0-18.8M2.6 12h18.8"
            className="stroke-link"
            strokeWidth="2.1"
          />
        </>
      )}
    </svg>
  );
}
