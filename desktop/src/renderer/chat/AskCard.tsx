import { useState } from "react";
import { Cable, Check, ChevronRight, FilePenLine, Globe, ListChecks, LockKeyhole, Plug, Terminal } from "lucide-react";
import { fenced, isSuggestion, type Ask, type AskReply, type Message, type Question } from "@server/contract.ts";
import { askOutcome } from "@client/messages.ts";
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

const ICONS = { command: Terminal, page: Globe, file: FilePenLine, tool: Plug, connection: Cable, choice: ListChecks, secret: LockKeyhole, work: null };
// What an ask of each kind keeps behind its button, as the words after "Show" and "Hide". An ask for a connection keeps nothing there.
const DETAIL = { command: "the command", page: "the address", file: "the file", tool: "everything it was given", connection: "", choice: "details", secret: "details", work: "what it will do" };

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
      {question.facts.map(([label, value], index) => (
        <p key={index} className="text-sm">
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
 * stands. One that hands the person the shared browser opens it, and has Hand
 * back and Skip. A choice or a private request has a field to answer in, and
 * Skip.
 */
export function AskAnswer({ message, ask }: { message: Message; ask: Ask }) {
  const computer = useActiveComputer();
  const [sending, setSending] = useState(false);
  const { question } = message;
  const connection = question?.connection;
  const written = question?.kind === "choice" || question?.kind === "secret";
  const suggestion = isSuggestion(message);
  if (ask !== "waiting") {
    const outcome = askOutcome(message, ask);
    return (
      <p key={outcome} className={cn("mt-2 flex animate-fade-in items-center gap-1.5 text-sm font-medium wrap-anywhere", suggestion && message.status !== "failed" ? "text-tint-ink" : "text-ink2")} data-testid="ask-outcome">
        {suggestion && ask === "allowed" && message.status === "done" ? <Check aria-hidden className="size-4" /> : null}
        {outcome}
      </p>
    );
  }
  const answer = (value: AskReply) => {
    if (sending) return;
    setSending(true);
    const signIn = connection && value === true;
    (signIn ? connect(connection) : answerAsk(message, value))
      .catch((failure) => problem(signIn ? "Couldn't connect" : "Couldn't answer", failure))
      .finally(() => setSending(false));
  };
  if (written) {
    return <AnswerField key={message.id} question={question} sending={sending} answer={answer} />;
  }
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
  if (question?.takeover) {
    return (
      <div className="mt-2 flex flex-wrap gap-2" data-testid="ask-answers">
        {computer?.host ? (
          <p className="w-full text-sm text-ink2">Open Sidebots on {computer.machine} to use the browser, then hand it back.</p>
        ) : (
          <Button size="lg" onClick={() => openPanel({ kind: "browser", agentId: message.agent_id })} className="bg-field shadow-none hover:bg-hover">
            <Globe aria-hidden className="size-4" />
            Open browser
          </Button>
        )}
        <Button size="lg" variant="primary" onClick={() => answer(true)} disabled={sending} className="bg-chat">
          Hand back
        </Button>
        <Button size="lg" variant="ghost" onClick={() => answer(false)} disabled={sending} className="text-ink2">
          Skip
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
    <div className="mt-2 flex max-w-md flex-col gap-2" data-testid="ask-answers">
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
          <div className="flex gap-2">
            <Button variant="primary" className="bg-chat" disabled={disabled} onClick={submit}>Send</Button>
            <Button variant="ghost" className="text-ink2" disabled={sending} onClick={skip}>Skip</Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
