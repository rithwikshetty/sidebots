import type { AgentWithLatest, Commitment, CommitmentPatch } from "@server/contract.ts";
import { dueLabel, followUpPrompt, isDueNow, isSnoozedActive, overdueCommitmentCount, snoozeOptions, type SnoozeOption } from "@client/commitments.ts";
import { listTime, nextTime } from "@client/time.ts";
import { needsYou, summary, type TodaySection } from "@client/today.ts";
import { AlarmClock, AlarmClockOff, Check, MessageSquareText, PenLine, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { closeToast, showToast } from "../ui/Toast.tsx";
import type { MenuEntry } from "../ui/Menu.tsx";
import { confirmDeleteCommitment, problem } from "./alerts.ts";
import { updateCommitment, updateDraft } from "./store.ts";
import { openChat } from "./view.ts";

/** What a row says under a commitment: who it is between, when it is due, comes back or was done, and whether that time has passed. */
export function commitmentWords(commitment: Commitment, now: number): { who: string | null; when: string | null; late: boolean } {
  const { owner, counterparty, status, due_at, snoozed_until, updated_at } = commitment;
  const who = owner === "other" ? `Waiting on ${counterparty ?? "someone"}` : counterparty ? `For ${counterparty}` : null;
  if (status === "done") return { who, when: `Done ${listTime(updated_at, now)}`, late: false };
  if (isSnoozedActive(commitment, now)) return { who, when: `Back ${nextTime(snoozed_until!, now)}`, late: false };
  return { who, when: dueLabel(due_at, now), late: isDueNow(commitment, now) };
}

/** Today in a line, with the commitments that are overdue, which need the person as much as an agent's question does. */
export function todayLine(sections: TodaySection[], commitments: Commitment[], now: number): string {
  const late = overdueCommitmentCount(commitments, now);
  if (!late) return summary(sections);
  const words = `${late} ${late === 1 ? "commitment" : "commitments"} overdue`;
  return needsYou(sections) ? `${summary(sections)} · ${words}` : words;
}

/** Changes where a commitment stands, and says so in a toast that can put it back as it was. Resolves to whether it changed. */
function move(commitment: Commitment, patch: CommitmentPatch, said: string): Promise<boolean> {
  const { id, title, status, snoozed_until } = commitment;
  return updateCommitment(id, patch).then(
    () => {
      const undo = () => {
        closeToast(toast);
        updateCommitment(id, { status, snoozed_until }).catch((failure) => problem("Couldn't undo it", failure));
      };
      const toast = showToast({ title: said, description: title, action: { label: "Undo", onClick: undo } });
      return true;
    },
    (failure) => (problem("Couldn't change it", failure), false),
  );
}

export const complete = (commitment: Commitment) => move(commitment, { status: "done", snoozed_until: null }, "Done");

const snooze = (commitment: Commitment, { at }: SnoozeOption) => void move(commitment, { status: "snoozed", snoozed_until: at }, `Snoozed until ${nextTime(at)}`);

/** Puts a commitment that was done or snoozed back among the open ones. */
export function reopen(commitment: Commitment): void {
  updateCommitment(commitment.id, { status: "open", snoozed_until: null }).catch((failure) => problem("Couldn't reopen it", failure));
}

/** The agent a commitment is taken up with: the one that tracked it, or the person's first. */
export function helperFor(commitment: Commitment, agents: AgentWithLatest[]): AgentWithLatest | undefined {
  return agents.find((agent) => agent.id === commitment.agent_id) ?? agents.find((agent) => !agent.hidden) ?? agents[0];
}

export const helpLabel = (commitment: Commitment) => (commitment.owner === "other" ? "Draft a nudge" : "Get help");

/** Opens the agent's chat with a message about the commitment ready to send, after whatever the person had already written there. */
export function askAbout(commitment: Commitment, agent: AgentWithLatest): void {
  const words = followUpPrompt(commitment);
  updateDraft(agent.id, ({ text }) => ({ text: !text.trim() ? words : text.includes(words) ? text : `${text.trimEnd()}\n\n${words}` }));
  openChat(agent.id);
}

/** When a commitment can be put off to, as the entries of a menu. */
export const snoozeEntries = (commitment: Commitment, now: number): MenuEntry[] => snoozeOptions(now).map((option) => ({ label: option.label, onSelect: () => snooze(commitment, option) }));

/** What can be done to a commitment, from its row and its dialog. `onEdit` is left out where it is open already. */
export function commitmentActions(commitment: Commitment, agents: AgentWithLatest[], now: number, onEdit?: () => void): MenuEntry[] {
  const done = commitment.status === "done";
  const helper = helperFor(commitment, agents);
  const source = agents.find((agent) => agent.id === commitment.agent_id);
  return [
    ...(done
      ? [{ label: "Reopen", icon: RotateCcw, onSelect: () => reopen(commitment) }]
      : [
          { label: "Mark done", icon: Check, onSelect: () => void complete(commitment) },
          ...(isSnoozedActive(commitment, now) ? [{ label: "End snooze", icon: AlarmClockOff, onSelect: () => reopen(commitment) }] : []),
          { label: "Snooze", icon: AlarmClock, entries: snoozeEntries(commitment, now) },
          ...(helper ? [{ label: helpLabel(commitment), note: `Opens your chat with ${helper.name}. You send it.`, icon: PenLine, onSelect: () => askAbout(commitment, helper) }] : []),
        ]),
    "separator",
    ...(onEdit ? [{ label: "Edit…", icon: Pencil, onSelect: onEdit }] : []),
    ...(source && commitment.source_message_id ? [{ label: "Show in chat", icon: MessageSquareText, onSelect: () => openChat(source.id, commitment.source_message_id!) }] : []),
    { label: "Delete…", icon: Trash2, danger: true, onSelect: () => void confirmDeleteCommitment(commitment) },
  ];
}
