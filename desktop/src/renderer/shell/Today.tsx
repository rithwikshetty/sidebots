import { useState, type CSSProperties } from "react";
import { Check, ChevronRight } from "lucide-react";
import { avatarStateOf } from "@server/contract.ts";
import { dateLine, itemTime, quickStart, today, type Jump, type SectionId, type StartStep, type TodayItem, type TodaySection } from "@client/today.ts";
import { cn } from "../lib/cn.ts";
import { todayLine } from "../lib/commitments.ts";
import { useActiveComputer } from "../lib/computers.ts";
import { useAgents, useAvatars, useBehind, useChatColor, useCommitments, useConnections, useOnline } from "../lib/store.ts";
import { openChat, openNewAgent, openPanel, openSettings } from "../lib/view.ts";
import { useMinute, useToday } from "../lib/window.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Commitments } from "./Commitments.tsx";
import { Mascot } from "./Screens.tsx";
import { TopBar } from "./TopBar.tsx";

const START_HIDDEN_KEY = "today-start-hidden";

const STATE_INK: Record<SectionId, string> = { decide: "text-tint-ink", failed: "text-danger", going: "text-tint-ink", next: "text-ink2", results: "text-ink2" };

function go(jump: Jump): void {
  if (jump.jobId) openPanel({ kind: "agent", agentId: jump.agentId, jobId: jump.jobId });
  else openChat(jump.agentId, jump.messageId);
}

export function Today() {
  const computer = useActiveComputer();
  const agents = useAgents();
  const behind = useBehind();
  const loaded = useAvatars().length > 0;
  const connections = useConnections();
  const online = useOnline();
  const day = useToday();
  const now = useMinute();
  const commitments = useCommitments();
  const sections = today(agents, day);
  const [startHidden, setStartHidden] = useState(() => localStorage.getItem(START_HIDDEN_KEY) === "1");
  const steps = quickStart(agents, connections);
  const starting = !startHidden && steps.some((step) => !step.done);
  const hideStart = () => {
    localStorage.setItem(START_HIDDEN_KEY, "1");
    setStartHidden(true);
  };

  const listed = (section: TodaySection) => (
    <section key={section.id} aria-label={section.title} data-testid={`today-${section.id}`} className="flex flex-col gap-0.5">
      <h2 className="mb-1 flex items-center gap-1.5 px-3 text-xs font-semibold text-ink2">
        {section.title}
        <span className="text-ink3 tabular-nums">{section.items.length}</span>
      </h2>
      {section.items.map((item) => (
        <ItemRow key={item.key} item={item} stateInk={STATE_INK[section.id]} online={online} time={itemTime(item, day)} />
      ))}
    </section>
  );
  // What the person owes and waits on comes after what their agents need from them, and before what the agents do by themselves.
  const needs = (section: TodaySection) => section.id === "decide" || section.id === "failed";

  return (
    <section className="flex h-full flex-col" data-testid="no-chat" aria-label="Today">
      <TopBar />
      {behind || !loaded ? null : agents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center pb-13">
          <EmptyState title="No agents yet" note="Click + to make one, then tell it what it's for." art={<Mascot state="resting" />}>
            <Button variant="primary" onClick={openNewAgent}>
              New agent
            </Button>
            {computer?.host ? null : (
              <Button variant="ghost" onClick={() => openSettings("phones")}>
                Pair a phone
              </Button>
            )}
          </EmptyState>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto" data-testid="today">
          <div className="mx-auto flex w-full max-w-[680px] flex-col gap-8 px-8 pt-2 pb-16">
            <header className="flex flex-col gap-1 px-3">
              <p className="text-sm text-ink2">{dateLine(day)}</p>
              <h1 className="text-figure font-semibold tracking-tight">Today</h1>
              <p className="text-sm text-ink2" data-testid="today-summary">
                {todayLine(sections, commitments ?? [], now)}
              </p>
            </header>
            {sections.filter(needs).map(listed)}
            <Commitments agents={agents} now={now} />
            {sections.filter((section) => !needs(section)).map(listed)}
            {sections.length === 0 ? <p className="px-3 text-sm text-pretty text-ink2">What your agents ask, finish and have on next shows here as it comes.</p> : null}
            {starting ? <GetStarted steps={steps} firstAgent={agents.find((agent) => !agent.hidden)?.id ?? agents[0]?.id} onHide={hideStart} /> : null}
          </div>
        </div>
      )}
    </section>
  );
}

function ItemRow({ item, stateInk, online, time }: { item: TodayItem; stateInk: string; online: boolean; time: string }) {
  const { agent } = item;
  const color = useChatColor(agent);
  return (
    <button
      type="button"
      onClick={() => go(item.jump)}
      style={color ? ({ "--chat": color } as CSSProperties) : undefined}
      className="group flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-hover focus-visible:-outline-offset-2 active:bg-press"
      data-testid={`today-item-${item.key}`}
    >
      <Avatar avatarId={agent.avatar_id} state={online ? avatarStateOf(agent) : "resting"} size={32} dimmed={!online} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="truncate text-base font-medium text-ink group-hover:text-tint-ink">{agent.name}</span>
            {item.state ? <span className={cn("shrink-0 text-xs font-medium", stateInk)}>{item.state}</span> : null}
          </span>
          <span className="shrink-0 text-xs text-ink2 tabular-nums">{time}</span>
        </span>
        <span className="flex items-center gap-2">
          <span className={cn("line-clamp-2 min-w-0 flex-1 text-sm text-pretty wrap-anywhere", item.unread ? "text-ink" : "text-ink2")}>{item.text}</span>
          {item.unread ? <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-tint" /> : null}
          <ChevronRight aria-hidden className="size-4 shrink-0 text-ink3 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </span>
      </span>
    </button>
  );
}

function GetStarted({ steps, firstAgent, onHide }: { steps: StartStep[]; firstAgent: string | undefined; onHide: () => void }) {
  const action = (step: StartStep) => {
    if (step.id === "agent") return { label: "New agent", run: openNewAgent };
    if (step.id === "apps") return { label: "Connect", run: () => openSettings("connections") };
    return firstAgent ? { label: "Open chat", run: () => openChat(firstAgent) } : null;
  };
  const done = steps.filter((step) => step.done).length;
  return (
    <section aria-label="Get started" data-testid="today-start" className="flex flex-col gap-0.5">
      <header className="mb-1 flex items-center gap-1.5 px-3">
        <h2 className="flex-1 text-xs font-semibold text-ink2">
          Get started <span className="font-normal text-ink3 tabular-nums">{`${done} of ${steps.length}`}</span>
        </h2>
        <Button size="sm" variant="ghost" className="-mr-2 text-ink2" onClick={onHide}>
          Hide
        </Button>
      </header>
      {steps.map((step) => {
        const next = step.done ? null : action(step);
        return (
          <div key={step.id} className="flex items-center gap-3 rounded-lg px-3 py-2.5" data-testid={`today-step-${step.id}`} data-done={step.done || undefined}>
            <span
              aria-label={step.done ? "Done" : "To do"}
              role="img"
              className={cn("grid size-5 shrink-0 place-items-center rounded-full", step.done ? "bg-ok text-on-tint" : "border-[1.5px] border-line-strong")}
            >
              {step.done ? <Check aria-hidden className="size-3" strokeWidth={3} /> : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className={cn("text-base font-medium", step.done ? "text-ink2 line-through decoration-ink3" : "text-ink")}>{step.title}</span>
              {step.done ? null : <span className="text-sm text-pretty text-ink2">{step.note}</span>}
            </span>
            {next ? (
              <Button size="sm" onClick={next.run}>
                {next.label}
              </Button>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
