import { memo, useState, type KeyboardEvent } from "react";
import { ChevronRight, Laptop, Monitor, Plus, Search, Settings, Sun } from "lucide-react";
import { needsYou, today } from "@client/today.ts";
import { cn } from "../lib/cn.ts";
import { useActiveComputer, useActiveName } from "../lib/computers.ts";
import { UPDATE, useAgents, useAvatars, useBehind, useConnection, useOnline, type Behind } from "../lib/store.ts";
import { closeChat, openChat, openNewAgent, openSearch, closeSearch, openSettings, useOpenChat, useSearching } from "../lib/view.ts";
import { mac, shortcut, useToday } from "../lib/window.ts";
import { IconButton } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { RetryButton } from "./Screens.tsx";
import { AgentRow } from "./SidebarRow.tsx";
import { SidebarSearch } from "./SidebarSearch.tsx";
import { TopBar } from "./TopBar.tsx";

/** What the sidebar says in place of the agents when the server on the `named` computer or this app is behind. */
const behindNote = (behind: Behind, named: string) =>
  `${behind === "computer" ? "It's older than this app." : `Sidebots on ${named} is newer than this app.`} Your agents show here again once it's updated.`;

/**
 * The person's agents, in a column at the left of the window. Its top bar
 * shows the wordmark above Today, the page shown while no chat is open, with
 * a count of what waits on the person, then Search and New agent. Each row opens its
 * agent's chat, and the open chat's row is marked, or Today's while none is.
 * Hidden agents wait under a line at the list's end, which a click opens, and
 * stay open or closed as the person left them while
 * search takes the agents' place. When the server on this computer and this
 * app speak different versions of the contract, a few words saying which to
 * update take the agents' place. At its foot are the computer and whether the
 * app reaches it, and Settings, with why and Retry above them while the main
 * process can't reach the server.
 */
export const Sidebar = memo(function Sidebar() {
  const agents = useAgents();
  const behind = useBehind();
  const searching = useSearching();
  // The avatars come with the server's first answer, so until then the app can't tell whether there are no agents.
  const empty = useAvatars().length > 0 && agents.length === 0;
  const [showHidden, setShowHidden] = useState(false);
  return (
    <nav aria-label="Agents" data-testid="sidebar" className="relative flex h-full flex-col bg-sidebar">
      <TopBar>
        <span className="text-lg font-semibold tracking-tight">Sidebots</span>
      </TopBar>
      {behind ? null : <TodayRow />}
      <div className="flex shrink-0 items-center gap-1 py-2 pr-3 pl-4">
        <h2 className="flex-1 text-xs font-semibold text-ink2">{searching ? "Search" : "Agents"}</h2>
        {behind || empty ? null : (
          <IconButton icon={Search} label="Search" shortcut={shortcut("K")} aria-pressed={searching} onClick={searching ? closeSearch : openSearch} data-testid="search-button" />
        )}
        {behind ? null : <IconButton icon={Plus} label="New agent" shortcut={shortcut("N")} onClick={openNewAgent} data-testid="new-agent-button" />}
      </div>
      {searching && !behind ? <SidebarSearch /> : <AgentList behind={behind} showHidden={showHidden} onShowHidden={setShowHidden} />}
      <Foot />
    </nav>
  );
});

function TodayRow() {
  const agents = useAgents();
  const current = useOpenChat() === null;
  const needs = needsYou(today(agents, useToday()));
  return (
    <Tooltip label="Today" shortcut={shortcut("T")} side="right">
      <button
        type="button"
        aria-current={current || undefined}
        aria-keyshortcuts={mac ? "Meta+T" : "Control+T"}
        onClick={closeChat}
        className="mx-2 flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-sm text-ink transition-colors duration-150 ease-out hover:bg-hover focus-visible:-outline-offset-2 active:bg-press aria-[current=true]:bg-press aria-[current=true]:font-semibold"
        data-testid="today-button"
      >
        <Sun aria-hidden className="size-4 shrink-0" strokeWidth={2.25} />
        <span className="flex-1 text-left">Today</span>
        {needs ? (
          <span aria-label={`${needs} need you`} className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-tint px-1.5 text-2xs font-semibold text-on-tint tabular-nums">
            {needs > 99 ? "99+" : needs}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}

/** The agents as rows, the ones the person hid under a line at the end. */
function AgentList({ behind, showHidden, onShowHidden }: { behind: Behind | null; showHidden: boolean; onShowHidden: (shown: boolean) => void }) {
  const agents = useAgents();
  const online = useOnline();
  const open = useOpenChat()?.agentId;
  const named = useActiveName();
  const shown = agents.filter((agent) => !agent.hidden);
  const hidden = agents.filter((agent) => agent.hidden);
  const row = (agent: (typeof agents)[number]) => <AgentRow key={agent.id} agent={agent} online={online} selected={agent.id === open} onOpen={() => openChat(agent.id)} />;

  if (behind) {
    return (
      <div className="flex flex-1 flex-col justify-center gap-1.5 px-6 text-center">
        <h2 className="text-base font-semibold">{UPDATE[behind]}</h2>
        <p className="text-sm text-ink2">{behindNote(behind, named)}</p>
      </div>
    );
  }

  return (
    <div onKeyDown={moveFocus} className="min-h-0 flex-1 overflow-y-auto pb-2" data-testid="agent-list">
      {shown.map(row)}
      {hidden.length ? (
        <>
          <button
            type="button"
            aria-expanded={showHidden}
            onClick={() => onShowHidden(!showHidden)}
            className="mx-2 mt-2 flex h-8 w-[calc(100%-16px)] items-center gap-1 rounded-md px-2 text-sm text-ink2 transition-colors hover:bg-hover hover:text-ink active:bg-press"
            data-testid="hidden-agents"
          >
            Hidden · {hidden.length}
            <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-200 ease-out", showHidden && "rotate-90")} strokeWidth={2.25} />
          </button>
          {showHidden ? hidden.map(row) : null}
        </>
      ) : null}
    </div>
  );
}

/** Moves focus from one row to the next or the one before with the arrow keys. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  rows[Math.min(Math.max(at + (event.key === "ArrowDown" ? 1 : -1), 0), rows.length - 1)].focus();
}

/**
 * The computer in use and whether the app reaches it, which a click opens
 * Settings at the computers from, and Settings. While the main
 * process can't reach the server, its words for why and Retry show above
 * them, and the list above gives up the room, so no row moves.
 */
function Foot() {
  const connection = useConnection();
  const computer = useActiveComputer();
  const Icon = computer?.host ? Monitor : Laptop;
  const online = useOnline();
  const behind = useBehind();
  const reached = online && !behind;
  return (
    <footer className="shrink-0">
      {connection.phase === "failed" ? (
        <div className="flex animate-fade-in items-center gap-2 border-b border-line py-2 pr-2.5 pl-4" data-testid="unreached">
          <p role="status" className="min-w-0 flex-1 text-xs text-pretty text-ink2">
            {connection.message}
          </p>
          <RetryButton size="sm" />
        </div>
      ) : null}
      <div className="flex items-center gap-1 py-2.5 pr-3 pl-2">
        <Tooltip label="Computers" side="top">
          <button
            type="button"
            onClick={() => openSettings("computers")}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 ease-out hover:bg-hover focus-visible:-outline-offset-2 active:bg-press"
            data-testid="computers-button"
          >
            <Icon aria-hidden className="size-4.5 shrink-0" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-semibold" data-testid="machine">
                {computer?.machine ?? "Your computer"}
              </span>
              <span className="flex items-center gap-1.5 text-xs text-ink2" data-testid="reach">
                <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full transition-colors duration-200", reached ? "bg-ok" : "bg-ink3")} />
                <span className="truncate">{behind ? UPDATE[behind] : online ? "Connected" : "Out of reach"}</span>
              </span>
            </span>
          </button>
        </Tooltip>
        <IconButton icon={Settings} label="Settings" shortcut={shortcut(",")} tooltipSide="top" onClick={() => openSettings()} data-testid="settings-button" />
      </div>
    </footer>
  );
}
