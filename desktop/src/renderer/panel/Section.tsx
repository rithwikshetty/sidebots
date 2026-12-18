import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn.ts";
import { TopBar } from "../shell/TopBar.tsx";
import { IconButton } from "../ui/Button.tsx";
import { Spinner } from "../ui/Spinner.tsx";

export function Choices<Id extends string>({ label, options, value, onChange }: { label: string; options: Partial<Record<Id, string>>; value: Id; onChange: (next: Id) => void }) {
  return (
    <RadioGroup aria-label={label} value={value} onValueChange={(next) => onChange(next as Id)} className="flex items-center gap-4 text-sm">
      {(Object.keys(options) as Id[]).map((id) => (
        <Radio.Root
          key={id}
          value={id}
          data-no-drag
          className="relative flex h-11 items-center text-ink2 transition-colors after:absolute after:inset-x-0 after:bottom-0.5 after:h-0.5 after:rounded-full hover:text-tint-ink data-checked:font-semibold data-checked:text-ink data-checked:after:bg-tint-ink"
        >
          {options[id]}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

export function EditorBar({ title, onClose, disabled }: { title: string; onClose: () => void; disabled?: boolean }) {
  return (
    <TopBar className="justify-between">
      <h2 className="text-xl font-semibold tracking-tight" data-testid="panel-title">
        {title}
      </h2>
      <IconButton icon={X} label="Close" shortcut={["Esc"]} onClick={onClose} disabled={disabled} />
    </TopBar>
  );
}

export function Section({ title, note, action, children, testId }: { title?: string; note?: string; action?: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <section aria-label={title} data-testid={testId}>
      {title ? (
        <div className={cn("mb-2.5 flex items-center justify-between gap-2", action && "sticky top-0 z-10 bg-sidebar")}>
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
          {action}
        </div>
      ) : null}
      {children}
      {note ? <p className="text-xs text-pretty wrap-anywhere text-ink2">{note}</p> : null}
    </section>
  );
}

/** The small title over a group, or over anything set out as one. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-xs font-semibold text-ink2">{children}</h3>;
}

const ROW = "flex min-h-11 w-full items-center gap-3 py-3.5 text-left";

export function Row({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn(ROW, className)} {...props} />;
}

export function RowButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(ROW, "rounded-sm transition-colors hover:text-tint-ink focus-visible:-outline-offset-2 active:bg-press disabled:pointer-events-none disabled:opacity-45", className)}
      {...props}
    />
  );
}

/** A row's words: its title, and a note under it. */
export function RowText({ title, note, lines }: { title?: ReactNode; note?: ReactNode; lines?: 2 }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
      {title ? <span className={cn("text-base font-medium", lines === 2 && "line-clamp-2")}>{title}</span> : null}
      {note ? <span className="text-xs text-ink2">{note}</span> : null}
    </span>
  );
}

export function LoadingRow() {
  return (
    <Row className="justify-center text-ink3">
      <Spinner size={14} />
    </Row>
  );
}
