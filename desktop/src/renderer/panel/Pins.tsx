import { useEffect, useState } from "react";
import { PinOff } from "lucide-react";
import { preview } from "@client/messages.ts";
import { listTime } from "@client/time.ts";
import { problem } from "../lib/alerts.ts";
import { loadPinned, togglePin, useAgent, useOnline, usePinned } from "../lib/store.ts";
import { openChat } from "../lib/view.ts";
import { useToday } from "../lib/window.ts";
import { IconButton } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";

/** The messages the person pinned in an agent's chat, the newest first. A click on one opens the chat at it. */
export function Pins({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  const pinned = usePinned(agentId);
  const online = useOnline();
  const today = useToday();
  const [state, setState] = useState<"loading" | "failed" | "loaded">("loading");
  useEffect(() => {
    if (online) loadPinned(agentId).then(() => setState("loaded"), () => setState("failed"));
  }, [agentId, online]);
  if (pinned.length === 0) {
    if (state === "loading") return null;
    return (
      <EmptyState
        title={state === "failed" ? "Couldn't load your pinned messages" : "Nothing pinned"}
        note={state === "failed" ? "Open this again to try once more." : "Right-click a message and choose Pin to keep it here."}
        className="h-full pb-13"
      />
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col gap-0.5 px-2 pt-1 pb-8" data-testid="pins">
      {[...pinned].sort((a, b) => b.order - a.order).map((message) => (
        <div key={message.id} className="group/row relative">
          <button
            type="button"
            onClick={() => openChat(agentId, message.id)}
            className="flex w-full flex-col gap-0.5 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-hover focus-visible:-outline-offset-2 active:bg-press"
            data-testid={`pin-${message.id}`}
          >
            <span className="flex w-full items-baseline gap-2 pr-8">
              <span className="truncate text-sm font-semibold">{message.sender === "person" ? "You" : agent?.name}</span>
              <span className="shrink-0 text-xs text-ink2 tabular-nums">{listTime(message.created_at, today)}</span>
            </span>
            <span className="line-clamp-3 text-base text-pretty wrap-anywhere">{preview(message)}</span>
          </button>
          <IconButton
            icon={PinOff}
            label="Unpin"
            size="sm"
            onClick={() => void togglePin(agentId, message.id, false).catch((failure) => problem("Couldn't unpin it", failure))}
            className="absolute top-2 right-2 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"
          />
        </div>
      ))}
    </div>
  );
}
