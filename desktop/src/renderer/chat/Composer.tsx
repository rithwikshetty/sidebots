import { useRef, type ClipboardEvent, type KeyboardEvent, type RefObject } from "react";
import { ArrowUp, AudioLines, ChevronRight, Mic, Plus, Reply, Sparkles, Square, X } from "lucide-react";
import type { AgentWithLatest, Message } from "@server/contract.ts";
import { MAX_FILES, fileKind, fileMeta, isImage } from "@client/files.ts";
import { preview } from "@client/messages.ts";
import { sentTo } from "@client/mentions.ts";
import type { Beside } from "@client/suggestions.ts";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { useActiveName } from "../lib/computers.ts";
import { useAgents, type AgentChanges } from "../lib/store.ts";
import { closePanel, openPanel, usePanel } from "../lib/view.ts";
import { useVoice } from "../lib/voice.ts";
import { mac } from "../lib/window.ts";
import { IconButton } from "../ui/Button.tsx";
import { ContextMenu } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { FileTile } from "./Attachments.tsx";
import { useDictation } from "./dictation.ts";
import { FILE_ICONS, usePreviews } from "./files.ts";
import { useMentions } from "./MentionList.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { FlowDots } from "./WorkingLine.tsx";

/**
 * The message field grows from one line to about eight and then scrolls.
 * The row below holds the file picker, the agent's skills, the model, the
 * microphone and Send. A press of the microphone dictates, and holding it down
 * records a voice note that goes on release. An @ offers the person's other
 * agents, and a line above the card says when the message goes straight to
 * them.
 * Enter sends and Shift+Enter starts a new line; Enter while an input method
 * is still composing a character does neither. Picked files sit in a tray
 * above the text, each with a button that removes it, and a message can go
 * with only files. While the agent works and there is nothing to send, Send
 * is Stop. While Sidebots is out of reach nothing can be sent, and a line
 * above the card says so. A reply shows what it answers above the card,
 * which Cancel or Esc lets go of. Work the person started from the agent's
 * suggestions shows above the card too, while it has any, and opens the
 * agent's page, which lists it.
 */
export function Composer({
  field,
  agent,
  onSet,
  value,
  onChange,
  files,
  onAdd,
  onRemove,
  replyTo,
  onCancelReply,
  beside,
  onSend,
  onNote,
  onStop,
  online,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  agent: AgentWithLatest;
  /** Changes what the agent answers with. */
  onSet: (changes: AgentChanges) => void;
  value: string;
  onChange: (text: string) => void;
  files: File[];
  onAdd: (files: File[]) => void;
  onRemove: (file: File) => void;
  replyTo: Message | null;
  onCancelReply: () => void;
  /** The work the agent does beside the chat, as the strip above the card says it. */
  beside: Beside | undefined;
  onSend: () => void;
  /** Takes a voice note: what it says, and its sound. */
  onNote: (said: string, sound: File) => void;
  /** Stops the agent's work. Given while the agent works. */
  onStop?: () => void;
  online: boolean;
}) {
  const { name } = agent;
  const computer = useActiveName();
  const picker = useRef<HTMLInputElement>(null);
  const inCall = useVoice().status !== "idle";
  const dictation = useDictation(field, inCall, (error) => problem("Couldn't record", error), onNote);
  const mentions = useMentions({ field, chatId: agent.id, value, onChange });
  const others = sentTo(value, useAgents(), agent.id);
  const skills = usePanel()?.kind === "skills";
  const canSend = !dictation.phase && online && (value.trim().length > 0 || files.length > 0);
  // With nothing to send, the button stops the agent's work instead.
  const stops = !canSend && online && onStop !== undefined && value.trim().length === 0 && files.length === 0;

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentions.takesKey(event)) return;
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (canSend) onSend();
  };

  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...event.clipboardData.files];
    if (pasted.length === 0) return;
    event.preventDefault();
    onAdd(pasted);
  };

  return (
    <div
      className="px-6 pt-3 pb-5.5"
      data-testid="composer"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || !dictation.phase) return;
        event.preventDefault();
        dictation.cancel();
      }}
    >
      {online ? null : (
        <p role="status" className="mb-2 animate-fade-in text-center text-sm text-ink2" data-testid="offline-line">
          {`Can't reach Sidebots on ${computer}.`}
        </p>
      )}
      {beside ? (
        <button
          type="button"
          onClick={() => openPanel({ kind: "agent", agentId: agent.id, tab: "work" })}
          className="mb-2 flex w-full animate-rise-in items-center gap-2.5 rounded-md py-1.5 pr-1.5 pl-3 text-left transition-colors hover:bg-hover"
          data-testid="work-strip"
        >
          <FlowDots count={3} size={4} running={beside.running} className="shrink-0 gap-1 text-tint-ink" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{beside.title}</p>
            <p key={beside.state} className="truncate animate-fade-in text-xs text-ink2">
              {beside.state}
              {beside.more > 0 ? ` · ${beside.more} more` : ""}
            </p>
          </div>
          <span className="grid size-8 shrink-0 place-items-center text-ink3">
            <ChevronRight aria-hidden className="size-4" strokeWidth={2} />
          </span>
        </button>
      ) : null}
      {replyTo ? (
        <div className="mb-2 flex animate-rise-in items-center gap-2.5 rounded-xl bg-field py-1.5 pr-1.5 pl-3" data-testid="replying">
          <Reply aria-hidden className="size-4 shrink-0 text-ink2" strokeWidth={2} />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">Replying to {replyTo.sender === "person" ? "yourself" : name}</p>
            <p className="truncate text-sm text-ink2">{preview(replyTo)}</p>
          </div>
          <IconButton icon={X} label="Cancel reply" shortcut={["Esc"]} onClick={onCancelReply} data-testid="cancel-reply" />
        </div>
      ) : others.length ? (
        <p role="status" className="mb-2 animate-fade-in px-3 text-sm text-ink2" data-testid="sent-to">
          Goes straight to <span className="font-semibold text-ink">{others.join(" and ")}</span>. The answer comes back here.
        </p>
      ) : null}
      <div
        onClick={(event) => {
          if (event.target instanceof HTMLDivElement && event.currentTarget.contains(event.target)) field.current?.focus();
        }}
        className="relative cursor-text rounded-composer bg-raised px-3.5 pt-3.5 pb-2.5 shadow-menu ring-1 ring-line transition-shadow focus-within:ring-line-strong"
        data-testid="composer-card"
      >
        {mentions.list}
        {files.length ? <Tray files={files} onRemove={onRemove} /> : null}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            onAdd([...(event.currentTarget.files ?? [])]);
            event.currentTarget.value = "";
          }}
          data-testid="file-input"
        />
        <textarea
          ref={field}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={keyDown}
          onPaste={paste}
          {...mentions.props}
          rows={1}
          placeholder={`Message ${name}`}
          aria-label={`Message ${name}`}
          className="block field-sizing-content max-h-[8lh] w-full resize-none bg-transparent px-1 text-message text-ink outline-none placeholder:truncate placeholder:text-ink2"
          data-testid="message-field"
        />
        <div className="mt-3.5 flex min-h-8 items-center gap-2.5">
          <IconButton
            icon={Plus}
            label="Add files"
            onClick={() => picker.current?.click()}
            disabled={files.length >= MAX_FILES}
            tooltipSide="top"
            className="[&>svg]:size-4.5"
            data-testid="add-files"
          />
          {dictation.phase ? null : (
            <IconButton
              icon={Sparkles}
              label="Skills"
              aria-expanded={skills}
              onClick={() => (skills ? closePanel() : openPanel({ kind: "skills", agentId: agent.id }))}
              tooltipSide="top"
              className={cn("-ml-1.5", skills && "text-tint-ink")}
              data-testid="open-skills"
            />
          )}
          {dictation.phase ? (
            <>
              <span role="status" className="ml-auto flex min-w-0 items-center gap-2 text-sm text-ink2">
                <FlowDots count={3} size={4} className="shrink-0 gap-1 text-chat" />
                <span className={cn("truncate", dictation.hold === "away" && "text-danger")}>{dictation.hold === "away" ? "Release to cancel" : {
                  starting: dictation.hold ? "Keep holding…" : dictation.note ? "Preparing to record…" : "Preparing dictation…",
                  downloading: "Downloading Apple speech model…",
                  listening: dictation.hold ? "Recording, release to send" : dictation.note ? "Recording a voice note" : "Listening on this Mac",
                  finishing: "Transcribing…",
                }[dictation.phase]}</span>
              </span>
              <IconButton icon={X} label={dictation.note ? "Cancel voice note" : "Cancel dictation"} shortcut={["Esc"]} tooltipSide="top" onClick={dictation.cancel} />
              {dictation.phase === "listening" ? (
                <IconButton icon={dictation.note ? ArrowUp : Square} label={dictation.note ? "Send voice note" : "Stop dictation"} tooltipSide="top" onClick={dictation.stop} className={cn("rounded-full bg-chat text-on-tint hover:bg-chat hover:text-on-tint", !dictation.note && "[&>svg]:size-3 [&>svg]:fill-current")} />
              ) : null}
            </>
          ) : (
            <>
              <ModelPicker agent={agent} onSet={onSet} returnTo={field} />
              {mac && !inCall ? (
                <ContextMenu
                  entries={[
                    { label: "Dictate", icon: Mic, onSelect: () => void dictation.start() },
                    { label: "Record a voice note", icon: AudioLines, onSelect: () => void dictation.start(true) },
                  ]}
                >
                  <IconButton
                    icon={Mic}
                    label="Dictate, or hold for a voice note"
                    tooltipSide="top"
                    onPointerDown={({ button, ctrlKey, clientX, clientY }) => button === 0 && !ctrlKey && dictation.press({ x: clientX, y: clientY })}
                    onKeyDown={(event) => {
                      if (event.key !== " " && event.key !== "Enter") return;
                      event.preventDefault();
                      if (!event.repeat) dictation.press(null);
                    }}
                    // A press by the pointer or a key is followed above. A click with neither is a screen reader's.
                    onClick={({ detail }) => detail === 0 && void dictation.start()}
                    data-testid="microphone"
                  />
                </ContextMenu>
              ) : null}
              <Tooltip label={stops ? "Stop" : "Send"} shortcut={stops ? undefined : ["↩"]} side="top">
                <button
                  type="button"
                  onClick={() => (stops ? onStop?.() : canSend && onSend())}
                  disabled={!canSend && !stops}
                  aria-label={stops ? "Stop" : "Send message"}
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-chat text-on-tint transition-[opacity,filter,scale] duration-150 ease-out hover:brightness-110 active:scale-95 disabled:bg-field disabled:text-ink2 disabled:hover:brightness-100"
                  data-testid={stops ? "stop" : "send"}
                >
                  {stops ? (
                    <Square key="stop" aria-hidden className="size-3 animate-fade-in fill-current" strokeWidth={2.5} />
                  ) : (
                    <ArrowUp key="send" aria-hidden className="size-[18px] animate-fade-in" strokeWidth={2.5} />
                  )}
                </button>
              </Tooltip>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** The files picked for the next message, above the text: a picture as a small square, any other file as a card with its kind's icon, its name, and its kind and size, each with a button that removes it. */
function Tray({ files, onRemove }: { files: File[]; onRemove: (file: File) => void }) {
  const previews = usePreviews(files);
  return (
    <div className="-mx-2 -mt-2 mb-1 flex gap-2 overflow-x-auto p-2" data-testid="tray">
      {files.map((file, index) => (
        <div key={`${index}-${file.name}-${file.size}`} className="relative shrink-0 animate-fade-in" data-testid="tray-item">
          {isImage(file.name) ? (
            <div className="size-14 overflow-hidden rounded-lg bg-field" role="img" aria-label={file.name}>
              {previews.get(file) ? <img src={previews.get(file)} alt="" className="size-full object-cover" /> : null}
            </div>
          ) : (
            <FileTile icon={FILE_ICONS[fileKind(file.name)]} name={file.name} meta={fileMeta(file.name, file.size)} className="h-14 w-44 rounded-lg bg-canvas py-0 pr-6" />
          )}
          <button
            type="button"
            onClick={() => onRemove(file)}
            aria-label={`Remove ${file.name}`}
            className={cn("absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-ink text-canvas shadow-control transition-[scale,opacity] hover:scale-110 active:scale-95")}
            data-testid="remove-file"
          >
            <X aria-hidden className="size-3" strokeWidth={3} />
          </button>
        </div>
      ))}
    </div>
  );
}
