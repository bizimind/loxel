import { cn } from "@/lib/utils";

interface SegmentsProps<T extends string | number> {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}

/** A row of buttons of which one is chosen. */
export function Segments<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: SegmentsProps<T>) {
  return (
    <div role="group" aria-label={label} className="bg-foreground/6 flex shrink-0 rounded-md p-0.5">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            "rounded px-2.5 py-1 whitespace-nowrap transition-colors",
            value === option.id
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
