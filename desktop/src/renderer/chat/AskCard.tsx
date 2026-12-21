import { useId, useState, type ReactNode } from "react";
import { Cable, Check, ChevronRight, Clock, FilePenLine, Globe, Lightbulb, ListChecks, LockKeyhole, Minus, Plug, Terminal, X } from "lucide-react";
import { fenced, isSuggestion, type Ask, type AskReply, type Message, type Question } from "@server/contract.ts";
import { askDetailLabel, askOutcome, askWhy } from "@client/messages.ts";
import type { Stacked } from "@client/suggestions.ts";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { useActiveComputer, useActiveName } from "../lib/computers.ts";
import { answerAsk, connect, useAgent, useConnections } from "../lib/store.ts";
import { openPanel } from "../lib/view.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { BrandLogo } from "../ui/BrandLogo.tsx";
import { Button } from "../ui/Button.tsx";
import { Input } from "../ui/Input.tsx";
import { Markdown } from "./Markdown.tsx";
import { FlowDots } from "./WorkingLine.tsx";

const ICONS = { command: Terminal, page: Globe, file: FilePenLine, tool: Plug, connection: Cable, choice: ListChecks, secret: LockKeyhole, work: Lightbulb };
// The answer that lets the agent go on once is last, in the chat's colour.
const YES = "min-w-24 bg-chat";
const NO = "min-w-24 bg-field shadow-none hover:bg-hover active:bg-press";

/**
 * What an agent asks to do, and the person's answer to it. While the agent
 * waits, an ask is a raised card framed in the chat's colour: the sort of
 * thing it is, this one in plain words, the facts that matter, the words of
 * a message it would send and the provider's reason for asking, over a row
 * with the answers and, behind a button, the thing itself when the card
 * doesn't say it already. The agent goes on, or leaves the thing undone, as
 * soon as one is pressed. One that came in while the chat was open, as
 * `arriving` says, grows into place under a ring of the chat's colour. Once
 * answered, or left, it is one line that says how it ended and opens to what
 * was asked. A suggestion is a lighter card with a dashed edge, since the
 * agent waits on nothing: it has Not now and Start, or Connect when its work
 * needs an app the person hasn't signed in to, and once started says where
 * its work stands. `from` is the agent that asks, for an ask shown in another
 * agent's chat, and the card then says whose it is. An ask for a connection
 * wears the connection's logo, once the window has the computer's list of
 * them. A suggestion at the top of a stack says its `place` among those the
 * agent offered with it.
 */
export function AskCard({ message, from, place, arriving = false }: { message: Message; from?: string; place?: Stacked; arriving?: boolean }) {
  const { question, ask } = message;
  // An ask that ends while it is drawn marks its end with motion, and one drawn already ended shows as it is.
  const [waited] = useState(ask === "waiting");
  const [arrives] = useState(arriving && waited);
  if (!question) return null;
  const started = isSuggestion(message) && ask === "allowed";
  if (ask && ask !== "waiting" && !started) return <Receipt message={message} question={question} ask={ask} from={from} settling={waited} />;
  return <Open message={message} question={question} from={from} place={place} arrives={arrives} />;
}

/** An ask in full: one that waits, or a suggestion whose work the person started. */
function Open({ message, question, from, place, arrives }: { message: Message; question: Question; from?: string; place?: Stacked; arrives: boolean }) {
  const asker = useAgent(from ?? "");
  const [open, setOpen] = useState(false);
  const logo = useConnections()?.find((each) => each.connection === question.connection)?.logo;
  const suggestion = question.kind === "work";
  const waiting = message.ask === "waiting";
  const Icon = ICONS[question.kind];
  const mark = logo ? <BrandLogo logo={logo} size={14} /> : <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.25} />;
  const placed =
    place && place.of > 1 ? (
      <span className="shrink-0 text-xs text-ink2 tabular-nums" data-testid="ask-place">
        {place.at} of {place.of}
      </span>
    ) : null;
  const label = askDetailLabel(question, open);
  const detail = label ? (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((shown) => !shown)}
      className="-ml-1 flex shrink-0 items-center gap-0.5 rounded-sm px-1 py-0.5 text-sm font-medium text-chat-ink transition-colors hover:bg-hover active:bg-press"
      data-testid="ask-detail"
    >
      <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-200 ease-out", open && "rotate-90")} strokeWidth={2.25} />
      {label}
    </button>
  ) : null;
  const body = (
    <>
      <Facts question={question} />
      {label && open ? (
        <div className="mt-2 animate-fade-in">
          <Markdown text={fenced(question.detail)} />
        </div>
      ) : null}
    </>
  );
  if (suggestion) {
    return (
      <div
        data-selectable
        data-testid="ask-card"
        className={cn("w-full max-w-lg rounded-xl border px-3.5 py-3 transition-colors duration-200", waiting ? "border-dashed border-chat-line" : "border-line", arrives && "animate-ask-in")}
      >
        <div className="flex gap-2.5">
          <span className="mt-0.75 shrink-0 text-chat-ink">{mark}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <p className="min-w-0 flex-1 text-base font-medium whitespace-pre-wrap">{question.what}</p>
              {placed}
            </div>
            {body}
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {waiting ? detail : <Standing message={message} />}
          {waiting ? <Answers message={message} question={question} /> : detail ? <span className="ml-auto">{detail}</span> : null}
        </div>
      </div>
    );
  }
  return (
    <div data-selectable data-testid="ask-card" className={cn("relative w-full max-w-lg rounded-xl border border-chat-line bg-raised px-3.5 pt-3 pb-2.5 wrap-anywhere shadow-card", arrives && "animate-ask-in")}>
      {arrives ? <span aria-hidden className="pointer-events-none absolute -inset-px animate-ask-ring rounded-[inherit] opacity-0" /> : null}
      <div className="flex items-center gap-2">
        <span className={cn("grid size-6 shrink-0 place-items-center rounded-md", logo ? "bg-field" : "bg-chat-wash text-chat-ink")}>{mark}</span>
        <span className="min-w-0 truncate text-sm font-semibold text-ink2">{question.title}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2.5">
          {asker ? (
            <span className="flex items-center gap-1 rounded-full bg-field py-0.5 pr-2 pl-1 text-xs font-medium text-ink2">
              <Avatar avatarId={asker.avatar_id} state="resting" size={16} />
              {asker.name} asks
            </span>
          ) : null}
          {waiting ? <span aria-hidden className="relative mr-0.5 size-1.5 rounded-full bg-chat-ink before:absolute before:inset-0 before:animate-beacon before:rounded-full before:bg-chat-ink" /> : null}
        </span>
      </div>
      <p className="mt-2 min-w-0 text-message font-semibold whitespace-pre-wrap">{question.what}</p>
      {body}
      {waiting ? (
        <div className="-mx-3.5 mt-3 flex flex-wrap items-center gap-2 border-t border-line px-3.5 pt-2.5">
          {detail}
          <Answers message={message} question={question} />
        </div>
      ) : detail ? (
        <div className="mt-2">{detail}</div>
      ) : null}
    </div>
  );
}

/** The facts of an ask, each label beside its value, under them the words of a message it would send, in a box that scrolls when they are long, and last the reason for asking. */
function Facts({ question }: { question: Question }) {
  const why = askWhy(question);
  return (
    <>
      {question.facts.length ? (
        <div className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
          {question.facts.map(([label, value], index) => (
            <p key={index} className="contents">
              <span className="text-ink2">{label}</span>
              <span className="min-w-0">{value}</span>
            </p>
          ))}
        </div>
      ) : null}
      {question.text?.trim() ? (
        <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-line bg-canvas px-3 py-2 text-sm whitespace-pre-wrap" data-testid="ask-text">
          {question.text}
        </div>
      ) : null}
      {why ? <p className="mt-1.5 text-sm text-ink2">{why}</p> : null}
    </>
  );
}

/** Where the work of a suggestion the person started stands: waiting its turn, working with its dots lit in turn, done, or not finished. */
function Standing({ message }: { message: Message }) {
  const outcome = askOutcome(message, "allowed");
  const { status } = message;
  return (
    <p
      key={outcome}
      className={cn(
        "flex animate-fade-in items-center gap-1.5 text-sm font-medium wrap-anywhere",
        status === "running" ? "text-chat-ink" : status === "failed" ? "text-danger" : status === "queued" ? "text-ink2" : "text-ink",
      )}
      data-testid="ask-outcome"
    >
      {status === "running" ? (
        <FlowDots count={3} size={4} className="gap-1" />
      ) : status === "done" ? (
        <Check aria-hidden className="size-4 animate-pop-in text-ok" strokeWidth={2.5} />
      ) : status === "failed" ? (
        <X aria-hidden className="size-4" strokeWidth={2.5} />
      ) : (
        <Clock aria-hidden className="size-3.5" strokeWidth={2.25} />
      )}
      {outcome}
    </p>
  );
}

/**
 * An ask that has ended, as one line: a mark for how it ended, what was
 * asked, whose ask and what sort when there is room, and the outcome in
 * words. The whole line opens and closes what was asked in full, with the
 * whole of the answer to a choice. `settling` is an ask that ended while it
 * was drawn, whose mark pops in.
 */
function Receipt({ message, question, ask, from, settling }: { message: Message; question: Question; ask: Exclude<Ask, "waiting">; from?: string; settling: boolean }) {
  const asker = useAgent(from ?? "");
  const [open, setOpen] = useState(false);
  const logo = useConnections()?.find((each) => each.connection === question.connection)?.logo;
  const Icon = ICONS[question.kind];
  const outcome = askOutcome(message, ask);
  const answer = question.kind === "choice" && ask === "allowed" ? question.selected : undefined;
  const written = question.kind === "choice" || question.kind === "secret";
  const Mark = ask === "allowed" ? Check : ask === "refused" ? X : written ? Clock : Minus;
  return (
    <div data-selectable data-testid="ask-card" data-ask={ask} className={cn("w-full max-w-lg rounded-lg border border-line wrap-anywhere", settling && "animate-fade-in")}>
      <div className="relative flex min-h-9 items-center gap-2 rounded-[inherit] py-1.5 pr-1.5 pl-2.5 transition-colors hover:bg-hover">
        <span
          aria-hidden
          className={cn(
            "grid size-4.5 shrink-0 place-items-center rounded-full",
            ask === "allowed" ? "bg-ok text-on-tint" : ask === "refused" ? "bg-field text-danger" : "bg-field text-ink2",
            settling && "animate-pop-in",
          )}
        >
          <Mark className="size-3" strokeWidth={3} />
        </span>
        <p className="min-w-0 flex-1 truncate text-sm">
          <span className="font-medium">{question.what}</span>
          <span className="text-ink2">
            {" · "}
            {asker ? `${asker.name} · ` : ""}
            {question.title}
          </span>
        </p>
        <span className={cn("max-w-[40%] shrink-0 truncate text-xs font-medium", ask === "allowed" ? "text-ink" : "text-ink2")} data-testid="ask-outcome">
          {outcome}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${outcome}. ${question.what}`}
          onClick={() => setOpen((shown) => !shown)}
          className="grid size-6 shrink-0 place-items-center rounded-sm text-ink3 after:absolute after:inset-0 after:rounded-lg focus-visible:outline-offset-0"
          data-testid="ask-receipt"
        >
          <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-200 ease-out", open && "rotate-90")} strokeWidth={2.25} />
        </button>
      </div>
      {open ? (
        <div className="animate-fade-in border-t border-line px-2.5 pt-2 pb-2.5">
          <div className="flex items-center gap-1.5 text-ink2">
            {logo ? <BrandLogo logo={logo} size={14} /> : <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.25} />}
            <span className="min-w-0 truncate text-sm font-semibold">{question.title}</span>
            {asker ? (
              <span className="ml-auto flex shrink-0 items-center gap-1 text-xs font-medium">
                <Avatar avatarId={asker.avatar_id} state="resting" size={16} />
                {asker.name} asked
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm whitespace-pre-wrap">{question.what}</p>
          <Facts question={question} />
          {answer ? (
            <p className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-sm">
              <span className="text-ink2">Answer</span>
              <span className="min-w-0 wrap-anywhere" data-testid="ask-answer">
                {answer}
              </span>
            </p>
          ) : null}
          {askDetailLabel(question) ? (
            <div className="mt-2">
              <Markdown text={fenced(question.detail)} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * An approval offers a one-time answer and, when the agent can remember
 * it, the scope of a lasting permission. A connection takes the person
 * through sign-in. One that hands the person the shared browser
 * opens it, and has Skip and Hand back. A choice or a private request has a
 * field to answer in, with Skip and Send.
 */
function Answers({ message, question }: { message: Message; question: Question }) {
  const computer = useActiveComputer();
  const scope = useId();
  const [sending, setSending] = useState(false);
  const { connection } = question;
  const answer = (value: AskReply) => {
    if (sending) return;
    setSending(true);
    const signIn = connection && !question.remember && value === true;
    (signIn ? connect(connection) : answerAsk(message, value))
      .catch((failure) => problem(signIn ? "Couldn't connect" : "Couldn't answer", failure))
      .finally(() => setSending(false));
  };
  const pair = (no: string, yes: string, size: "sm" | "md" = "md"): ReactNode => (
    <>
      <Button size={size} variant={size === "sm" ? "ghost" : "secondary"} onClick={() => answer(false)} disabled={sending} className={size === "sm" ? "text-ink2" : NO}>
        {no}
      </Button>
      <Button size={size} variant="primary" onClick={() => answer(true)} disabled={sending} className={size === "sm" ? "bg-chat px-3" : YES}>
        {yes}
      </Button>
    </>
  );
  if (question.kind === "choice" || question.kind === "secret") {
    return <AnswerField key={message.id} question={question} sending={sending} answer={answer} />;
  }
  if (isSuggestion(message)) {
    return (
      <div className="ml-auto flex items-center gap-1.5" data-testid="ask-answers">
        {pair("Not now", connection ? "Connect" : "Start", "sm")}
      </div>
    );
  }
  if (question.takeover) {
    return (
      <div className="flex w-full flex-wrap items-center gap-2" data-testid="ask-answers">
        {computer?.host ? (
          <p className="w-full text-sm text-ink2">Open Sidebots on {computer.machine} to use the browser, then hand it back.</p>
        ) : (
          <Button onClick={() => openPanel({ kind: "browser", agentId: message.agent_id })}>
            <Globe aria-hidden className="size-4" />
            Open browser
          </Button>
        )}
        <span className="ml-auto flex gap-2">{pair("Skip", "Hand back")}</span>
      </div>
    );
  }
  if (question.remember) {
    return (
      <div className="flex w-full flex-wrap items-center gap-2" data-testid="ask-answers">
        <div id={scope} className="w-full text-sm wrap-anywhere">
          <span className="block text-xs text-ink2">“Always allow” applies to</span>
          <span>{question.remember}</span>
        </div>
        <Button aria-describedby={scope} disabled={sending} onClick={() => answer({ remember: true })} className="h-auto min-h-8 max-w-full py-1 whitespace-normal">
          Always allow for this bot
        </Button>
        <span className="ml-auto flex flex-wrap justify-end gap-2">{pair("Deny", "Allow once")}</span>
      </div>
    );
  }
  return (
    <div className="ml-auto flex gap-2" data-testid="ask-answers">
      {connection ? pair("Not now", "Connect") : pair("Don't allow", "Allow")}
    </div>
  );
}

function AnswerField({ question, sending, answer }: { question: Question; sending: boolean; answer: (value: AskReply) => void }) {
  const computer = useActiveName();
  const [text, setText] = useState("");
  const secret = question.kind === "secret";
  const placeholder = secret ? "Private value" : "Type another answer";
  const disabled = sending || !text.trim();
  const skip = () => {
    setText("");
    answer(false);
  };
  const submit = () => {
    if (disabled) return;
    answer(secret ? { secret: text } : { choice: text.trim() });
    if (secret) setText("");
  };
  return (
    <div className="flex w-full flex-col gap-2" data-testid="ask-answers">
      {secret ? (
        <p className="text-sm text-ink2">{`This stays out of chat. The agent can read it in a temporary file on ${computer} until this turn ends.`}</p>
      ) : question.options?.map((choice) => (
        <Button key={choice} disabled={sending} onClick={() => answer({ choice })} className="h-auto min-h-9 justify-start rounded-lg py-2 text-left wrap-anywhere whitespace-normal">
          {choice}
        </Button>
      ))}
      {!question.fixedOptions ? (
        <>
          <Input
            type={secret ? "password" : "text"}
            autoComplete="off"
            spellCheck={!secret}
            aria-label={placeholder}
            placeholder={placeholder}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
            }}
            disabled={sending}
            className="h-9"
          />
          <div className="flex justify-end gap-2">
            <Button className={NO} disabled={sending} onClick={skip}>Skip</Button>
            <Button variant="primary" className={YES} disabled={disabled} onClick={submit}>Send</Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
