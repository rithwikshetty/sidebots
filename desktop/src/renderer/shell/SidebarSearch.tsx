import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Circle, CircleCheck, Search, StickyNote, X, type LucideIcon } from "lucide-react";
import type { AgentWithLatest, SearchAll } from "@server/contract.ts";
import { cn } from "../lib/cn.ts";
import { commitmentWords } from "../lib/commitments.ts";
import { searchAll, useAgents, useOnline } from "../lib/store.ts";
import { closeSearch, openChat, openCommitment, openPanel, useOpenChat } from "../lib/view.ts";
import { useMinute } from "../lib/window.ts";
import { IconButton } from "../ui/Button.tsx";
import { Input } from "../ui/Input.tsx";
import { ROW, RowBody } from "./SidebarRow.tsx";

// How long the person rests from typing before the server is asked.
const SEARCH_DELAY_MS = 200;

/** A result of a search: its row, and what a click on it or Enter opens. */
type Result = { id: string; row: ReactNode; open: () => void };

const NOTHING: SearchAll = { messages: [], facts: [], commitments: [] };

/**
 * Search, at the top of the sidebar in the agents' place: a field, and while
 * it holds text, what it matches, a group to each kind: the agents by name,
 * commitments, facts, and the messages from every chat. The arrow keys move
 * through the results, Enter or a click opens the one chosen, and Esc closes
 * search.
 */
export function SidebarSearch() {
  const agents = useAgents();
  const online = useOnline();
  const now = useMinute();
  const chat = useOpenChat();
  const [typed, setTyped] = useState("");
  const search = typed.trim();
  const found = useFound(search);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const { messages, facts, commitments } = found ?? NOTHING;
  const agentOf = (id?: string | null) => agents.find((agent) => agent.id === id);
  const groups: { title: string; results: Result[] }[] = !search
    ? []
    : [
        {
          title: "Agents",
          results: agents
            .filter((agent) => agent.name.toLowerCase().includes(search.toLowerCase()))
            .map((agent) => ({ id: `result-${agent.id}`, row: <RowBody agent={agent} online={online} />, open: () => openChat(agent.id) })),
        },
        {
          title: "Commitments",
          results: commitments.map((commitment) => {
            const { who, when } = commitmentWords(commitment, now);
            const line = [who, when].filter(Boolean).join(" · ") || "No due date";
            return {
              id: `found-commitment-${commitment.id}`,
              row: <Plain icon={commitment.status === "done" ? CircleCheck : Circle} title={commitment.title} line={line} />,
              open: () => openCommitment(commitment),
            };
          }),
        },
        {
          title: "Facts",
          results: facts.flatMap((fact) => {
            const agent = agentOf(chat?.agentId) ?? agentOf(fact.source_agent_id) ?? agents[0];
            if (!agent) return [];
            return [{ id: `found-fact-${fact.id}`, row: <Plain icon={StickyNote} title={fact.key} line={fact.value} />, open: () => openPanel({ kind: "agent", agentId: agent.id, tab: "memory", factId: fact.id }) }];
          }),
        },
        {
          title: "Messages",
          results: messages.flatMap((message) => {
            const agent = agentOf(message.agent_id);
            return agent ? [{ id: `found-${message.id}`, row: <RowBody agent={agent} online={online} found={message} search={search} />, open: () => openChat(agent.id, message.id) }] : [];
          }),
        },
      ];
  const results = groups.flatMap((group) => group.results);
  const shown = Math.min(active, results.length - 1);

  useEffect(() => setActive(0), [search]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${shown}"]`)?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  function key(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length) setActive((shown + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else if (event.key === "Enter" && results[shown]) {
      event.preventDefault();
      results[shown].open();
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2">
        <Input
          autoFocus
          icon={Search}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={key}
          placeholder="Search"
          aria-label="Search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls="search-results"
          aria-activedescendant={results.length ? `search-result-${shown}` : undefined}
          aria-autocomplete="list"
          spellCheck={false}
          data-testid="search"
          className="flex-1"
        />
        <IconButton icon={X} label="Close search" onClick={closeSearch} />
      </div>
      <div ref={list} id="search-results" role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto pb-2">
        {groups.map(({ title, results: rows }) =>
          rows.length ? (
            <div key={title} role="group" aria-label={title} className="pb-2">
              <div aria-hidden className="px-4 pt-2 pb-1 text-xs font-semibold text-ink2">
                {title}
              </div>
              {rows.map((result) => {
                const index = results.indexOf(result);
                return (
                  <div
                    key={result.id}
                    id={`search-result-${index}`}
                    role="option"
                    aria-selected={index === shown}
                    data-index={index}
                    data-testid={result.id}
                    onPointerMove={() => setActive(index)}
                    onClick={result.open}
                    className={cn(ROW, index === shown && "bg-hover")}
                  >
                    {result.row}
                  </div>
                );
              })}
            </div>
          ) : null,
        )}
        {search && found && results.length === 0 ? <p className="animate-fade-in pt-6 text-center text-sm text-ink2">No results</p> : null}
      </div>
    </div>
  );
}

/** A commitment or a fact as a result: its icon where an agent has its avatar, what it is, and a line about it. */
function Plain({ icon: Icon, title, line }: { icon: LucideIcon; title: string; line: string }) {
  return (
    <>
      <span className="grid size-8 shrink-0 place-items-center text-ink2">
        <Icon aria-hidden className="size-[18px]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-base font-medium text-ink">{title}</span>
        <span className="truncate text-xs text-ink2">{line}</span>
      </span>
    </>
  );
}

/** The messages, commitments and facts that contain `text`. Null until the server has answered. */
function useFound(text: string): SearchAll | null {
  const [found, setFound] = useState<SearchAll | null>(null);
  useEffect(() => {
    if (!text) return setFound(null);
    let current = true;
    const keep = (all: SearchAll) => current && setFound(all);
    const timer = setTimeout(() => searchAll(text).then(keep, () => keep(NOTHING)), SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text]);
  return found;
}
