import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { FilePlus2 } from "lucide-react";
import type { AgentWithLatest, Message } from "@server/contract.ts";
import { MAX_FILES, voiceNote } from "@client/files.ts";
import { workBeside } from "@client/suggestions.ts";
import { changeOrSay, problem } from "../lib/alerts.ts";
import { markRead, send, stop, updateDraft, useAgent, useDraft, useMessages, useOnline, useOutgoing } from "../lib/store.ts";
import { useLooking, useWrites } from "../lib/view.ts";
import { quiet } from "../lib/sound.ts";
import { voice } from "../lib/voice.ts";
import { typing } from "../lib/window.ts";
import { confirm } from "../ui/Confirm.tsx";
import { ChatBar } from "./ChatBar.tsx";
import { Composer } from "./Composer.tsx";
import { withAdded } from "./files.ts";
import { Timeline, type TimelineHandle } from "./Timeline.tsx";

/** An agent's chat, in the middle of the window: its top bar, its messages, and the field to write the next one in. */
export function Chat({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  if (!agent) return null;
  return <ChatWith agent={agent} />;
}

function ChatWith({ agent }: { agent: AgentWithLatest }) {
  const online = useOnline();
  const messages = useMessages(agent.id);
  const waitingOn = useAgent(agent.waiting_on ?? "");
  const text = useDraft(agent.id, "text");
  const files = useDraft(agent.id, "files");
  const replyTo = useDraft(agent.id, "replyTo");
  const outgoing = useOutgoing(agent.id);
  const [dragging, setDragging] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const timeline = useRef<TimelineHandle>(null);

  const add = (added: File[]) => {
    if (added.length === 0) return;
    const { files: taken, refused } = withAdded(files, added);
    updateDraft(agent.id, { files: taken });
    if (refused) problem("Can't add that", new Error(refused));
    field.current?.focus();
  };

  const reply = useCallback(
    (message: Message) => {
      updateDraft(agent.id, { replyTo: message });
      field.current?.focus();
    },
    [agent.id],
  );

  function onSend() {
    void send(agent.id, (message) => confirm({ title: "Retry the earlier message?", message, action: "Retry" })).catch((failure) => problem("Couldn't confirm delivery", failure));
    timeline.current?.toEnd();
    field.current?.focus();
  }

  /** Sends a voice note as it is. With something already in the field, it joins that for the person to look over. */
  function onNote(said: string, sound: File) {
    let alone = false;
    updateDraft(agent.id, (current) => {
      const note = voiceNote(current, said, sound);
      alone = note.alone;
      if (note.refused) problem("Can't add that", new Error(note.refused));
      return note.draft;
    });
    if (alone && online) onSend();
    else field.current?.focus();
  }

  const onStop = () => void stop(agent.id).catch((failure) => problem("Couldn't stop", failure));

  // The field takes the cursor as the chat opens, and each time the person asks to write.
  const writes = useWrites();
  useEffect(() => field.current?.focus(), [writes]);

  // What the person types anywhere in the window goes to the field, unless it went somewhere they type, or to what floats over the window, as a dialog and a menu do. Space stays where it went, since it presses the button that has focus.
  useEffect(() => {
    const typed = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1 || event.key === " ") return;
      if (typing(event.target) || (event.target instanceof Element && event.target.closest("[data-floating]"))) return;
      field.current?.focus();
    };
    window.addEventListener("keydown", typed);
    return () => window.removeEventListener("keydown", typed);
  }, []);

  useMarkRead(agent);

  useEffect(
    () => () => {
      voice.endWith(agent.id);
      quiet();
    },
    [agent.id],
  );

  // Esc lets go of the message being replied to wherever focus is in the chat, unless something open in it, as a menu, takes Esc first.
  const cancelReply = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || !replyTo || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    updateDraft(agent.id, { replyTo: null });
  };

  // Files dragged over the chat show where they can be dropped. Entering and leaving each part of the chat comes as its own event, so the count says when the files have left it.
  const over = useRef(0);
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const drag = {
    onDragEnter: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      over.current += 1;
      setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      over.current = Math.max(0, over.current - 1);
      if (over.current === 0) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      over.current = 0;
      setDragging(false);
      add([...event.dataTransfer.files]);
    },
  };

  return (
    <section aria-label={agent.name} data-testid="chat" className="relative flex h-full flex-col" onKeyDown={cancelReply} {...drag}>
      <ChatBar agent={agent} />
      <Timeline agent={agent} outgoing={outgoing} onReply={reply} handle={timeline} />
      <div className="mx-auto w-full max-w-chat shrink-0">
        <Composer
          field={field}
          agent={agent}
          onSet={(changes) => changeOrSay(agent.id, changes)}
          value={text}
          onChange={(text) => updateDraft(agent.id, { text })}
          files={files}
          onAdd={add}
          onRemove={(file) => updateDraft(agent.id, { files: files.filter((each) => each !== file) })}
          replyTo={replyTo}
          onCancelReply={() => updateDraft(agent.id, { replyTo: null })}
          beside={workBeside(agent, messages)}
          onSend={onSend}
          onNote={onNote}
          onStop={agent.working || waitingOn ? onStop : undefined}
          online={online}
        />
      </div>
      {dragging ? (
        <div className="pointer-events-none absolute inset-2 z-20 grid animate-fade-in place-items-center rounded-xl border-2 border-dashed border-chat bg-canvas/90" data-testid="drop-overlay">
          <div className="flex flex-col items-center gap-2 text-center">
            <FilePlus2 aria-hidden className="size-7 text-chat" strokeWidth={1.75} />
            <p className="text-base font-semibold">Drop to add to your message</p>
            <p className="text-sm text-ink2">Up to {MAX_FILES} files, 95 MB in all</p>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Marks the chat read while the person is looking at it: each time something
 * new comes in, and each time they come back to it. A chat they aren't looking
 * at, as one in a window behind another or under Settings, waits until they
 * are.
 */
function useMarkRead(agent: AgentWithLatest): void {
  const looking = useLooking(agent.id);
  const latest = agent.latest?.id;
  useEffect(() => {
    if (looking) markRead(agent.id);
  }, [agent.id, latest, agent.unread, looking]);
}
