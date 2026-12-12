import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";
import { cn } from "../lib/cn.ts";

export function Segmented<Id extends string>({
  options,
  value,
  onChange,
  label,
  disabled = false,
  className,
}: {
  options: Partial<Record<Id, ReactNode>>;
  value: Id;
  onChange: (value: Id) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  const ids = Object.keys(options) as Id[];
  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => onChange(next as Id)}
      aria-label={label}
      disabled={disabled}
      className={cn("grid h-9 data-disabled:opacity-45", className)}
      style={{ gridTemplateColumns: `repeat(${ids.length}, minmax(0, 1fr))` }}
    >
      {ids.map((id) => (
        <Radio.Root
          key={id}
          value={id}
          className={cn(
            "flex min-w-0 items-center justify-center gap-1.5 border-b-2 px-1 text-sm font-medium transition-colors duration-150",
            id === value ? "border-tint-ink text-ink" : "border-transparent text-ink2 not-data-disabled:hover:text-ink",
          )}
        >
          {options[id]}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
