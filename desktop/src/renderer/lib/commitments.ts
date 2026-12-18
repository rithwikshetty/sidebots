import { commitmentStatus, type AgentWithLatest, type Commitment, type CommitmentPatch } from "@server/contract.ts";
import { followUpPrompt, helpLabel, helperFor, isSnoozedActive, snoozeOptions, type SnoozeOption } from "@client/commitments.ts";
import { nextTime } from "@client/time.ts";
export { commitmentWords, todayLine, helperFor, helpLabel } from "@client/commitments.ts";
import { AlarmClock, AlarmClockOff, Check, MessageSquareText, PenLine, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { closeToast, showToast } from "../ui/Toast.tsx";
import type { MenuEntry } from "../ui/Menu.tsx";
import { confirmDeleteCommitment, problem } from "./alerts.ts";
import { updateCommitment, updateDraft } from "./store.ts";
import { openChat } from "./view.ts";

/** Changes where a commitment stands, and says so in a toast that can put it back as it was. Resolves to whether it changed. */
function move(commitment: Commitment, patch: CommitmentPatch, said: string): Promise<boolean> {
  const { id, title } = commitment;
  return updateCommitment(id, patch).then(
    () => {
      const undo = () => {
        closeToast(toast);
        const status = commitmentStatus(commitment);
        updateCommitment(id, { status, snoozed_until: status === "snoozed" ? commitment.snoozed_until : null }).catch((failure) => problem("Couldn't undo it", failure));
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
