import { useState, type KeyboardEvent, type RefObject } from "react";
import { mentionAt, mentionable, withMention } from "@client/mentions.ts";
import type { AgentWithLatest } from "@server/contract.ts";
import { cn } from "../lib/cn.ts";
import { useAgents } from "../lib/store.ts";
import { Avatar } from "../ui/Avatar.tsx";

// The most agents the list offers at once.
const MOST = 6;

/**
 * The agents a mention being typed in the field may be of. `props` are the
 * field's, `takesKey` uses the keys that move through the list, pick from it
 * and close it, and `list` is what the list shows.
 */
export function useMentions({ field, chatId, value, onChange }: { field: RefObject<HTMLTextAreaElement | null>; chatId: string; value: string; onChange: (text: string) => void }) {
  const agents = useAgents();
  const [caret, setCaret] = useState<number | null>(null);
  const [marked, setMarked] = useState(0);
  // The mention the person closed the list on, by where its @ is.
  const [closed, setClosed] = useState<number | null>(null);
  const mention = caret === null ? null : mentionAt(value, caret);
  const offered = mention && mention.at !== closed ? mentionable(agents, chatId, mention.typed).slice(0, MOST) : [];
  const at = Math.min(marked, offered.length - 1);

  const pick = ({ name }: AgentWithLatest) => {
    const next = withMention(value, mention!, name);
    onChange(next.text);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  return {
    props: {
      "aria-autocomplete": "list" as const,
      "aria-controls": offered.length ? "mentions" : undefined,
      "aria-activedescendant": offered.length ? `mention-${offered[at]!.id}` : undefined,
      onSelect: () => {
        const { selectionStart = 0, selectionEnd = 0 } = field.current ?? {};
        const next = selectionStart === selectionEnd ? selectionStart : null;
        if (next === caret) return;
        setCaret(next);
        setMarked(0);
        if (next === null || mentionAt(field.current!.value, next)?.at !== closed) setClosed(null);
      },
      onBlur: () => setCaret(null),
    },
    takesKey(event: KeyboardEvent): boolean {
      if (!offered.length || event.nativeEvent.isComposing) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") setMarked((at + (event.key === "ArrowDown" ? 1 : offered.length - 1)) % offered.length);
      else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") pick(offered[at]!);
      else if (event.key === "Escape") setClosed(mention!.at);
      else return false;
      event.preventDefault();
      return true;
    },
    list: offered.length ? (
      <div id="mentions" role="listbox" aria-label="Agents" className="absolute bottom-full left-0 z-10 mb-2 w-64 animate-fade-in rounded-lg bg-raised p-1 shadow-menu" data-testid="mentions">
        {offered.map((agent, index) => (
          <div
            key={agent.id}
            id={`mention-${agent.id}`}
            role="option"
            aria-selected={index === at}
            // The field keeps the cursor while a name is picked.
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={() => setMarked(index)}
            onClick={() => pick(agent)}
            className={cn("flex h-9 items-center gap-2 rounded-sm px-2 text-sm", index === at && "bg-tint text-on-tint")}
          >
            <Avatar avatarId={agent.avatar_id} state="resting" size={24} />
            <span className="truncate">{agent.name}</span>
          </div>
        ))}
      </div>
    ) : null,
  };
}
