import { BellOff, CalendarClock, ChevronDown, Ellipsis, Sparkles } from "lucide-react";
import { avatarStateOf, type AgentWithLatest } from "@server/contract.ts";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { freshStart, useOnline } from "../lib/store.ts";
import { closePanel, openPanel, usePanel } from "../lib/view.ts";
import { agentActions } from "../shell/SidebarRow.tsx";
import { TopBar } from "../shell/TopBar.tsx";
import { Avatar } from "../ui/Avatar.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { CallControls } from "./CallControls.tsx";

/**
 * The top of a chat: the agent's avatar acting out how it is, and its name,
 * which open the agent in the panel, the voice call with it, and a menu of
 * what can be done to it: a fresh start, mute, hide and delete. It lies over the messages, which
 * show a line under it once they have scrolled under it.
 */
export function ChatBar({ agent, scrolled }: { agent: AgentWithLatest; scrolled: boolean }) {
  const online = useOnline();
  const state = avatarStateOf(agent);
  const panel = usePanel();
  const jobs = panel?.kind === "agent" && panel.agentId === agent.id && panel.tab === "jobs";
  return (
    <TopBar className={cn("absolute inset-x-0 top-0 z-10 border-b border-transparent bg-canvas transition-colors duration-150", scrolled && "border-line")}>
      <button
        type="button"
        onClick={() => openPanel({ kind: "agent", agentId: agent.id })}
        aria-label={`About ${agent.name}`}
        className="flex h-10 min-w-0 items-center gap-2 rounded-md px-2 transition-colors hover:bg-hover active:bg-press"
        data-testid="chat-agent"
      >
        <Avatar avatarId={agent.avatar_id} state={online ? (state === "replied" ? "resting" : state) : "resting"} size={32} dimmed={!online} />
        <h1 className="truncate text-lg font-semibold tracking-tight" data-testid="chat-name">
          {agent.name}
        </h1>
        {agent.muted ? <BellOff role="img" aria-label="Muted" className="size-3 shrink-0 text-ink3" strokeWidth={2.25} /> : null}
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-ink2" />
      </button>
      <div className="flex-1" />
      <CallControls agent={agent} online={online} />
      <Button
        variant="ghost"
        aria-expanded={jobs}
        onClick={() => (jobs ? closePanel() : openPanel({ kind: "agent", agentId: agent.id, tab: "jobs" }))}
        className={cn("px-2 hover:text-tint-ink", jobs && "text-tint-ink")}
        data-testid="chat-jobs"
      >
        <CalendarClock aria-hidden className="size-4" />
        Jobs
      </Button>
      <Menu
        align="end"
        trigger={<IconButton icon={Ellipsis} label="Chat menu" data-testid="chat-menu" />}
        entries={[
          {
            label: "Fresh start",
            note: "Clears what the agent has in mind. Your chat and its memory stay.",
            icon: Sparkles,
            onSelect: () => void freshStart(agent.id).catch((failure) => problem("Couldn't start fresh", failure)),
          },
          "separator",
          ...agentActions(agent),
        ]}
      />
    </TopBar>
  );
}
