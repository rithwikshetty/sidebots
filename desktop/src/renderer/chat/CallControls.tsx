import { useEffect, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import type { AgentWithLatest } from "@server/contract.ts";
import { callTime, voiceLabel } from "@client/voice.ts";
import { cn } from "../lib/cn.ts";
import { useAgent } from "../lib/store.ts";
import { startCall, useVoice, voice } from "../lib/voice.ts";
import { IconButton } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

/**
 * The chat's call button, and while a call with this agent is on, where it
 * stands, how long it has run and what was last said, with mute and hang up.
 * A call with another agent leaves the button resting, naming that agent.
 */
export function CallControls({ agent, online }: { agent: AgentWithLatest; online: boolean }) {
  const call = useVoice();
  const other = useAgent(call.status !== "idle" && call.agentId !== agent.id ? (call.agentId ?? "") : "");
  const now = useSecond(call.startedAt !== null);

  if (call.status === "idle" || call.agentId !== agent.id) {
    const label = other ? `On a call with ${other.name}` : online ? `Call ${agent.name}` : "Calls need Sidebots on this computer";
    return <IconButton icon={Phone} label={label} disabled={!online || call.status !== "idle"} onClick={() => void startCall(agent.id)} data-testid="call-start" />;
  }

  const last = call.turns.at(-1);
  const speaking = call.status === "speaking";
  return (
    <div className="flex h-8 min-w-0 animate-fade-in items-center gap-1 rounded-full bg-chat-wash pr-1 pl-3" data-testid="call">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full bg-chat", call.status === "connecting" || call.status === "ending" ? "animate-flow" : speaking && "scale-125 transition-transform")} />
      <span aria-live="polite" className="ml-1 shrink-0 text-sm font-medium text-ink">
        {voiceLabel(call)}
      </span>
      {call.startedAt !== null ? <span className="shrink-0 text-sm text-ink2 tabular-nums">{callTime(now - call.startedAt)}</span> : null}
      {last ? (
        <span className="ml-1 max-w-64 min-w-0 truncate text-sm text-ink2" title={last.text}>
          {last.speaker === "person" ? "You: " : ""}
          {last.text}
        </span>
      ) : null}
      <IconButton
        icon={call.muted ? MicOff : Mic}
        label={call.muted ? "Unmute" : "Mute"}
        aria-pressed={call.muted}
        disabled={call.status === "ending"}
        onClick={() => voice.setMuted(!call.muted)}
        className={cn("ml-1 rounded-full", call.muted && "text-danger hover:text-danger")}
        data-testid="call-mute"
      />
      <Tooltip label="Hang up">
        <button
          type="button"
          aria-label="Hang up"
          disabled={call.status === "ending"}
          onClick={() => voice.end()}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-danger text-on-tint transition-[filter,scale,opacity] duration-150 hover:brightness-110 active:scale-[0.97] disabled:opacity-45"
          data-testid="call-end"
        >
          <PhoneOff aria-hidden className="size-3.5" strokeWidth={2.25} />
        </button>
      </Tooltip>
    </div>
  );
}

/** The time, in milliseconds since 1970, to the second while `ticking`. */
function useSecond(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return ticking ? now : 0;
}
