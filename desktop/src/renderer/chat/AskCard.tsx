import { useState } from "react";
import { Cable, Check, ChevronRight, FilePenLine, Globe, Plug, Terminal } from "lucide-react";
import { fenced, isSuggestion, type Ask, type Message, type Question } from "@server/contract.ts";
import { WORK, type Stacked } from "@client/suggestions.ts";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { answerAsk, connect, useAgent, useConnections } from "../lib/store.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { BrandLogo } from "../ui/BrandLogo.tsx";
import { Button } from "../ui/Button.tsx";
import { Markdown } from "./Markdown.tsx";

const ICONS = { command: Terminal, page: Globe, file: FilePenLine, tool: Plug, connection: Cable, work: null };
// What an ask of each kind keeps behind its button, as the words after "Show" and "Hide". An ask for a connection keeps nothing there.
const DETAIL = { command: "the command", page: "the address", file: "the file", tool: "everything it was given", connection: "", work: "what it will do" };
// How an ask ended, as the chat says it.
const ASKED: Record<Exclude<Ask, "waiting">, string> = { allowed: "Allowed", refused: "Not allowed", unanswered: "Not answered" };
// How an ask for a connection ended.
const CONNECTED: typeof ASKED = { allowed: "Connected", refused: "Not connected", unanswered: "Not connected" };

/**
 * What an agent asks to do: the sort of thing it is, this
 * one in plain words, the facts that matter and the provider's reason for
 * asking. The thing itself, such as the command, opens with a button, so a
 * person reads words first and can still see all that Allow lets happen.
 * `from` is the agent that asks, for an ask shown in another agent's chat,
 * and the card then says whose it is. An ask for a connection wears the
 * connection's logo, once the window has the computer's list of them. A
 * suggestion at the top of a stack says its `place` among those the agent
 * offered with it.
 */
export function AskCard({ question, from, place }: { question: Question; from?: string; place?: Stacked }) {
  const asker = useAgent(from ?? "");
  const [open, setOpen] = useState(false);
  const suggestion = question.kind === "work";
  const Icon = ICONS[question.kind];
  const logo = useConnections()?.find((each) => each.connection === question.connection)?.logo;
  const detail = question.detail ? (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((shown) => !shown)}
      className={cn(
        "flex shrink-0 items-center gap-0.5 rounded-sm text-sm font-medium transition-colors hover:bg-hover active:bg-press",
        suggestion ? "self-start p-0.5 text-ink2" : "-ml-1 mt-1 px-1 py-0.5 text-tint-ink",
      )}
      data-testid="ask-detail"
    >
      <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-200 ease-out", open && "rotate-90")} strokeWidth={2.25} />
      <span className={suggestion ? "sr-only" : undefined}>{open ? "Hide" : "Show"} {DETAIL[question.kind]}</span>
    </button>
  ) : null;
  return (
    <div data-selectable data-testid="ask-card">
      {asker ? (
        <div className="-ml-0.5 mb-1.5 flex items-center gap-1.5">
          <Avatar avatarId={asker.avatar_id} state="resting" size={16} />
          <span className="text-sm font-semibold text-ink2">{asker.name} asks</span>
        </div>
      ) : null}
      {Icon ? (
        <div className="flex items-center gap-1.5 text-ink2">
          {logo ? <BrandLogo logo={logo} size={14} /> : <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.25} />}
          <span className="text-sm font-semibold">{question.title}</span>
        </div>
      ) : null}
      <div className="flex items-baseline gap-2">
        {suggestion && logo ? <BrandLogo logo={logo} size={14} /> : null}
        <p className={suggestion ? "min-w-0 text-base" : "mt-px mb-1.5 min-w-0 text-message font-semibold"}>{question.what}</p>
        {suggestion && detail}
        {place && place.of > 1 ? (
          <span className="ml-auto shrink-0 text-xs text-ink2 tabular-nums" data-testid="ask-place">
            {place.at} of {place.of}
          </span>
        ) : null}
      </div>
      {question.facts.map(([label, value]) => (
        <p key={label} className="text-sm">
          <span className="text-ink2">{label}</span>
          <span className="ml-2">{value}</span>
        </p>
      ))}
      {question.why ? <p className="mt-1.5 text-sm text-ink2">{question.why}</p> : null}
      {!suggestion && detail}
      {open ? (
        <div className="mt-2 animate-fade-in">
          <Markdown text={fenced(question.detail)} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * At the foot of an ask: Don't allow and Allow while the agent waits
 * for the person's answer, and how the ask ended once it has. The agent goes
 * on, or leaves the thing undone, as soon as one is pressed. An ask for a
 * connection has Not now and Connect, which takes the person through the
 * app's sign-in, and the agent goes on once they have signed in. A
 * suggestion has Not now and Start, or Connect when its work needs an app the
 * person hasn't signed in to, and once started its foot says where its work
 * stands.
 */
export function AskAnswer({ message, ask }: { message: Message; ask: Ask }) {
  const [sending, setSending] = useState(false);
  const connection = message.question?.connection;
  const suggestion = isSuggestion(message);
  if (ask !== "waiting") {
    const outcome = suggestion && ask === "allowed" ? WORK[message.status] : (connection ? CONNECTED : ASKED)[ask];
    return (
      <p key={outcome} className={cn("mt-2 flex animate-fade-in items-center gap-1.5 text-sm font-medium", suggestion && message.status !== "failed" ? "text-tint-ink" : "text-ink2")} data-testid="ask-outcome">
        {suggestion && ask === "allowed" && message.status === "done" ? <Check aria-hidden className="size-4" /> : null}
        {outcome}
      </p>
    );
  }
  const answer = (allow: boolean) => {
    setSending(true);
    (connection && allow ? connect(connection) : answerAsk(message, allow))
      .catch((failure) => problem(connection && allow ? "Couldn't connect" : "Couldn't answer", failure))
      .finally(() => setSending(false));
  };
  if (suggestion) {
    return (
      <div className="mt-2 flex items-center gap-1.5" data-testid="ask-answers">
        <Button size="sm" variant="primary" onClick={() => answer(true)} disabled={sending} className="rounded-full px-3">
          {connection ? "Connect" : "Start"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => answer(false)} disabled={sending} className="rounded-full text-ink2">
          Not now
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-2 flex flex-wrap gap-2" data-testid="ask-answers">
      <Button size="lg" onClick={() => answer(false)} disabled={sending} className="min-w-28 rounded-full bg-field shadow-none hover:bg-hover">
        {connection ? "Not now" : "Don't allow"}
      </Button>
      <Button size="lg" variant="primary" onClick={() => answer(true)} disabled={sending} className="min-w-28 rounded-full bg-chat">
        {connection ? "Connect" : "Allow"}
      </Button>
    </div>
  );
}
