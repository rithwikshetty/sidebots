import { useEffect, useState } from "react";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { Button } from "./Button.tsx";

// How long Copy says the text was copied.
const COPIED_MS = 2_000;

/** Text to hand to something else, such as a link or a key, in one line that is cut when it is long, with a button that copies it. `what` names it when that fails. */
export function CopyLine({ text, what, testId, className }: { text: string; what: string; testId?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [text]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      (reason) => problem(`Couldn't copy ${what}`, reason),
    );
  return (
    <div className={cn("flex items-center gap-2 rounded-md bg-field py-1 pr-1 pl-2.5", className)}>
      <span data-selectable className="min-w-0 flex-1 truncate font-mono text-xs text-ink2" title={text} data-testid={testId}>
        {text}
      </span>
      <Button size="sm" onClick={copy} className="min-w-16" aria-label={copied ? undefined : `Copy ${what}`}>
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
