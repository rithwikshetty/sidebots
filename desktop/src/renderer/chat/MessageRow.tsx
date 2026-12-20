import { memo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, CalendarClock, Copy, Pin, PinOff, Reply, Square, Volume2 } from "lucide-react";
import { isSuggestion, type Message } from "@server/contract.ts";
import { fileKind, fileMeta, isImage, isPage } from "@client/files.ts";
import { preview } from "@client/messages.ts";
import type { OutgoingMessage } from "@client/store.ts";
import type { Stacked } from "@client/suggestions.ts";
import { listTime } from "@client/time.ts";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { resend, togglePin, useAbout, useAgent } from "../lib/store.ts";
import { readAloud, useReading } from "../lib/sound.ts";
import { openPanel } from "../lib/view.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { IconButton } from "../ui/Button.tsx";
import { ContextMenu } from "../ui/Menu.tsx";
import { AskCard } from "./AskCard.tsx";
import { FileCard, FileTile, PageCard, Photos } from "./Attachments.tsx";
import { FILE_ICONS, usePreviews } from "./files.ts";
import { Markdown } from "./Markdown.tsx";
import { SwitchNotice } from "./SwitchNotice.tsx";

/** How a row comes into the chat: as it is, rising into place as a new message does, or settling from its faded copy as the person's own does. */
export type Arrival = "none" | "rise" | "settle";

/** What a message is drawn as: a line across the chat when it tells of a change of what the agent answers with, a small grey note when Sidebots says it, nothing when it has nothing to show, as a turn that ended without a reply, and a message otherwise. */
export function drawnAs(message: Message): "switch" | "notice" | "nothing" | "message" {
  if (message.switched) return "switch";
  if (message.sender === "sidebots") return "notice";
  return message.body || message.reply_to || message.question || message.attachments.length > 0 ? "message" : "nothing";
}

/**
 * A message in the chat, with the agent or job above a reply and an
 * inline action for a suggestion. One that is `continued` carries on from the
 * agent's message before it, and sits close under it without the agent's name
 * again. The person's own is a bubble of the chat's colour. Their newest
 * message shows its receipt and a failed message offers "Send again", and a
 * pinned one says so under it, which opens the chat's pins. A Reply or Read aloud button shows beside the message while the pointer
 * or focus is on it, and a right-click, or the menu key or Shift+F10 while it
 * has focus, offers Reply, Copy text and Pin.
 */
export const MessageRow = memo(function MessageRow({
  chatId,
  message,
  quoted,
  from,
  place,
  continued,
  receipt,
  arrival,
  flashing,
  onReply,
  onPageShown,
}: {
  /** The agent whose chat it is in, which isn't always the one that sent it. */
  chatId: string;
  message: Message;
  /** The message it answers, when it answers one the window has. */
  quoted: Message | undefined;
  /** The agent that sent it, when that isn't the chat's own. */
  from?: string;
  /** Its place in its stack, for a suggestion at the top of one. */
  place?: Stacked;
  /** Whether it carries on from the agent's message drawn before it. */
  continued: boolean;
  /** Whether the message carries the chat's receipt, as the person's newest does. */
  receipt: boolean;
  arrival: Arrival;
  flashing: boolean;
  onReply: (message: Message) => void;
  /** Hears when a page the message carries has shown. */
  onPageShown: (message: Message) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  // The buttons are there only while the pointer or focus is on the message, so a long chat holds one message's, not every one's.
  const [near, setNear] = useState(false);
  const reading = useReading(message.id);
  if (message.switched) return <SwitchNotice message={message} switched={message.switched} className={cn(arrival !== "none" && "animate-rise-in", flashing && "animate-flash")} />;
  if (message.sender === "sidebots") {
    return (
      <p
        data-message-id={message.id}
        data-testid="notice"
        data-selectable
        className={cn("mx-auto mt-2.5 max-w-[80%] rounded-md px-6 text-center text-sm text-ink2", arrival !== "none" && "animate-rise-in", flashing && "animate-flash")}
      >
        {message.body}
      </p>
    );
  }
  if (drawnAs(message) === "nothing") return null;
  const mine = message.sender === "person";
  const suggestion = isSuggestion(message);
  // A page is the agent's to send. An HTML file from the person is a file, as it is to the agent.
  const drawn = (path: string) => !mine && isPage(path);
  const photos = message.attachments.filter((path) => isImage(path));
  const pages = message.attachments.filter(drawn);
  const files = message.attachments.filter((path) => !isImage(path) && !drawn(path));

  const copy = () => {
    const selected = window.getSelection();
    const within = selected && !selected.isCollapsed && row.current?.contains(selected.anchorNode) ? selected.toString() : "";
    void navigator.clipboard.writeText(within || message.body).catch((failure) => problem("Couldn't copy it", failure));
  };
  const reply = () => onReply(message);
  const pin = () => void togglePin(chatId, message.id, !message.pinned).catch((failure) => problem(message.pinned ? "Couldn't unpin it" : "Couldn't pin it", failure));
  const speaks = !mine && !message.question && message.body !== "";
  const read = { label: reading ? "Stop reading" : "Read aloud", icon: reading ? Square : Volume2, onSelect: () => readAloud(message) };

  return (
    <ContextMenu
      entries={[
        { label: "Reply", icon: Reply, onSelect: reply },
        ...(speaks ? [read] : []),
        { label: "Copy text", icon: Copy, onSelect: copy },
        message.pinned ? { label: "Unpin", icon: PinOff, onSelect: pin } : { label: "Pin", icon: Pin, onSelect: pin },
      ]}
      className="block"
    >
      <div
        ref={row}
        onPointerEnter={() => setNear(true)}
        onPointerLeave={() => setNear(false)}
        onFocus={() => setNear(true)}
        onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setNear(false)}
        data-message-id={message.id}
        data-message-row
        tabIndex={-1}
        data-testid={mine ? "message-mine" : "message-theirs"}
        data-status={message.status}
        className={cn(
          "-mx-2 flex flex-col gap-1 rounded-xl px-2 focus-visible:outline-offset-0",
          suggestion ? "mt-4" : continued ? "mt-2" : "mt-5.5",
          mine ? "items-end" : "items-start",
          arrival === "rise" && "animate-rise-in",
          arrival === "settle" && "animate-settle",
          flashing && "animate-flash",
        )}
      >
        {!mine && !suggestion && !from && !continued ? <Byline message={message} /> : null}
        <Said
          mine={mine}
          body={message.body}
          quote={message.reply_to ? (quoted ? preview(quoted) : "An earlier message") : undefined}
          photos={photos.length ? <Photos agentId={message.agent_id} paths={photos} end={mine} /> : null}
          pages={pages.map((path) => (
            <PageCard key={path} agentId={message.agent_id} path={path} onShown={() => onPageShown(message)} />
          ))}
          files={files.map((path) => (
            <FileCard key={path} agentId={message.agent_id} path={path} />
          ))}
          ask={message.question ? <AskCard message={message} from={from} place={place} arriving={arrival === "rise"} /> : undefined}
          aside={
            near || reading ? (
              <span className="flex animate-fade-in flex-col">
                {near ? <IconButton icon={Reply} label="Reply" size="sm" onClick={reply} tooltipSide="top" data-testid="reply-button" /> : null}
                {speaks ? <IconButton icon={read.icon} label={read.label} size="sm" onClick={read.onSelect} tooltipSide="top" className={cn(reading && "text-chat-ink")} data-testid="read-aloud" /> : null}
              </span>
            ) : null
          }
        />
        {mine && message.status === "failed" ? (
          <button
            type="button"
            onClick={() => void resend(message).catch((failure) => problem("Not sent", failure))}
            className="mr-1 animate-fade-in rounded-sm px-1 text-xs font-semibold text-chat-ink hover:underline"
            data-testid="send-again"
          >
            Send again
          </button>
        ) : receipt ? (
          <Receipt message={message} />
        ) : null}
        {message.pinned ? (
          <button
            type="button"
            onClick={() => openPanel({ kind: "pins", agentId: chatId })}
            className={cn("flex animate-fade-in items-center gap-1 rounded-sm text-2xs text-ink2 transition-colors hover:text-chat-ink", mine && "mr-1")}
            data-testid="pinned"
          >
            <Pin aria-hidden className="size-3" strokeWidth={2.25} />
            Pinned
          </button>
        ) : null}
      </div>
    </ContextMenu>
  );
});

function Byline({ message }: { message: Message }) {
  const agent = useAgent(message.agent_id);
  const about = useAbout(message.job_id ? message.agent_id : "");
  const job = about?.jobs.find((each) => each.id === message.job_id);
  const time = new Date(message.created_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (job) {
    return (
      <div className="mb-2.5 flex w-full items-center gap-3">
        <button
          type="button"
          onClick={() => openPanel({ kind: "agent", agentId: message.agent_id, tab: "jobs", jobId: job.id })}
          className="flex min-w-0 items-center gap-2 rounded-sm text-left text-xl font-semibold tracking-tight hover:text-chat-ink"
          data-testid="job-link"
        >
          <CalendarClock aria-hidden className="size-5 shrink-0 text-chat-ink" />
          <span className="truncate" title={job.title}>
            {job.title}
          </span>
          <ArrowUpRight aria-hidden className="size-3.5 shrink-0 text-ink2" />
        </button>
        <time className="ml-auto shrink-0 text-sm text-ink2">{time}</time>
      </div>
    );
  }
  return (
    <div className="mb-0.5 flex w-full items-center gap-2">
      {agent ? <Avatar avatarId={agent.avatar_id} state="resting" size={24} /> : null}
      <span className="truncate text-sm font-semibold">{agent?.name}</span>
      <time className="shrink-0 text-xs text-ink2">{time}</time>
    </div>
  );
}

/**
 * Under the person's newest message: "Delivered" while it waits for the
 * agent, and "Read" with the time once the agent has taken it in. The words
 * fade in as they change.
 */
function Receipt({ message }: { message: Message }) {
  const read = message.status !== "queued";
  const words = read ? `Read ${listTime(message.seen_at ?? message.created_at)}` : "Delivered";
  return (
    <span key={words} className="mr-1 animate-fade-in text-2xs text-ink2" data-testid="receipt">
      {words}
    </span>
  );
}

/**
 * A message the person sent that the server hasn't answered for yet, with
 * what it quotes when it is a reply. `after` is the person's newest message
 * when they sent it, so the copy goes once a newer one is in the chat.
 */
export type Outgoing = OutgoingMessage<File>;

/** The person's message as it goes, faded at the chat's end until the server has it. */
export function OutgoingRow({ outgoing }: { outgoing: Outgoing }) {
  const photos = outgoing.files.filter((file) => isImage(file.name));
  const files = outgoing.files.filter((file) => !isImage(file.name));
  const previews = usePreviews(photos);
  const urls = photos.map((file) => previews.get(file)).filter((url) => url !== undefined);
  return (
    <div className="mt-5.5 flex flex-col items-end gap-1 opacity-70" data-testid="message-sending">
      <Said
        mine
        body={outgoing.body}
        quote={outgoing.quote}
        photos={
          urls.length ? (
            <div className="flex flex-wrap justify-end gap-1">
              {urls.map((url) => (
                <img key={url} src={url} alt="" className={cn("rounded-xl bg-field object-cover", urls.length === 1 ? "max-h-[228px] max-w-[228px]" : "size-[104px]")} />
              ))}
            </div>
          ) : null
        }
        files={files.map((file, index) => (
          <FileTile key={index} icon={FILE_ICONS[fileKind(file.name)]} name={file.name} meta={fileMeta(file.name, file.size)} />
        ))}
      />
    </div>
  );
}

/**
 * Pictures, pages and files above the words, with the message being
 * answered quoted first. The person's words are in a bubble of the chat's
 * colour, and an agent's are on the chat itself. An ask's card takes the
 * place of the words, and Reply sits beside the last part of the message.
 */
function Said({
  mine,
  body,
  quote,
  photos,
  pages = [],
  files,
  ask,
  aside,
}: {
  mine: boolean;
  body: string;
  quote?: string;
  photos: ReactNode;
  pages?: ReactNode[];
  files: ReactNode[];
  ask?: ReactNode;
  aside?: ReactNode;
}) {
  const parts: { key: string; node: ReactNode; width: string }[] = [];
  if (photos) parts.push({ key: "photos", node: photos, width: "max-w-full" });
  pages.forEach((page, index) => parts.push({ key: `page-${index}`, node: page, width: "w-full" }));
  if (files.length) parts.push({ key: "files", node: <div className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}>{files}</div>, width: "max-w-full" });
  if (body || quote || ask) {
    parts.push({
      key: "bubble",
      width: mine ? "max-w-[85%]" : "w-full",
      node: (
        <div
          data-side={mine ? "end" : "start"}
          data-testid="bubble"
          className={cn("min-w-0 text-message wrap-anywhere", mine && "rounded-bubble rounded-br-sm bg-chat px-3.5 py-2.25 text-on-tint selection:bg-on-tint/30")}
        >
          {quote ? (
            <div aria-label={`In reply to: ${quote}`} className={cn("mt-0.5 mb-1.5 border-l-2 pl-2 text-sm", mine ? "border-on-tint/60" : "border-ink2 text-ink2")} data-testid="quote">
              <p className="line-clamp-3 break-words">{quote}</p>
            </div>
          ) : null}
          {ask ?? (body && mine ? <p data-selectable className="whitespace-pre-wrap">{body}</p> : body ? <Markdown text={body} /> : null)}
        </div>
      ),
    });
  }
  return parts.map((part, index) => (
    <div key={part.key} className={cn("relative min-w-0", part.width)}>
      {part.node}
      {aside && index === parts.length - 1 ? <span className={cn("absolute top-1/2 -translate-y-1/2", mine ? "right-full mr-1" : "left-full")}>{aside}</span> : null}
    </div>
  ));
}
