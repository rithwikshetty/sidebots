import { BellOff, CalendarClock, ChevronDown, Ellipsis, Globe, Pin, Sparkles } from "lucide-react";
import { avatarStateOf, type AgentWithLatest } from "@server/contract.ts";
import { problem } from "../lib/alerts.ts";
import { useActiveComputer } from "../lib/computers.ts";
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
 * which open the agent in the panel, its browser, the voice call with it, and a menu of
 * what can be done to it: its pinned messages, a fresh start, mute, hide and
 * delete.
 */
export function ChatBar({ agent }: { agent: AgentWithLatest }) {
  const online = useOnline();
  const computer = useActiveComputer();
  const state = avatarStateOf(agent);
  const panel = usePanel();
  const jobs = panel?.kind === "agent" && panel.agentId === agent.id && panel.tab === "jobs";
  const browser = panel?.kind === "browser";
  return (
    <TopBar>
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
      {computer?.host ? null : (
        <IconButton
          icon={Globe}
          label="Browser"
          aria-expanded={browser}
          onClick={() => (browser ? closePanel() : openPanel({ kind: "browser", agentId: agent.id }))}
          className={cn(browser && "text-tint-ink")}
          data-testid="chat-browser"
        />
      )}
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
          { label: "Pinned messages", icon: Pin, onSelect: () => openPanel({ kind: "pins", agentId: agent.id }) },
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
