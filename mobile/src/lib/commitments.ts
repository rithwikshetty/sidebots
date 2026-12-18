import type { AgentWithLatest, Commitment, CommitmentPatch } from "@server/contract";
import { followUpPrompt, helpLabel, helperFor, isSnoozedActive, snoozeOptions } from "@client/commitments";
import { confirmDeleteCommitment, problem } from "./alerts";
import { haptics } from "./haptics";
import { openChat } from "./push";
import { updateCommitment, updateDraft } from "./state";
import type { MessageMenuAction } from "../../modules/message-menu/src";

export { commitmentWords, todayLine } from "@client/commitments";

/** Changes where a commitment stands. Resolves to whether it changed. */
function move(commitment: Commitment, patch: CommitmentPatch): Promise<boolean> {
  haptics.select();
  return updateCommitment(commitment.id, patch).then(
    () => true,
    (failure) => (problem("Couldn't change it", failure), false),
  );
}

export const complete = (commitment: Commitment) => move(commitment, { status: "done", snoozed_until: null });

/** Puts a commitment that was done or snoozed back among the open ones. */
export const reopen = (commitment: Commitment) => move(commitment, { status: "open", snoozed_until: null });

/** Opens the agent's chat with a message about the commitment ready to send, after whatever the person had already written there. */
function askAbout(commitment: Commitment, agent: AgentWithLatest): void {
  const words = followUpPrompt(commitment);
  updateDraft(agent.id, ({ text }) => ({ text: !text.trim() ? words : text.includes(words) ? text : `${text.trimEnd()}\n\n${words}` }));
  openChat(agent.id);
}

/** What can be done to a commitment, as the actions of a menu and what each one does. `onDeleted` is called once it is deleted. */
export function commitmentMenu(commitment: Commitment, agents: AgentWithLatest[], now: number, onDeleted?: () => void): { actions: MessageMenuAction[]; act: (id: string) => void } {
  const done = commitment.status === "done";
  const helper = done ? undefined : helperFor(commitment, agents);
  const source = commitment.source_message_id ? agents.find((agent) => agent.id === commitment.agent_id) : undefined;
  const later = snoozeOptions(now);
  const actions: MessageMenuAction[] = [
    done ? { id: "reopen", title: "Reopen", systemImage: "arrow.uturn.backward", group: "stands" } : { id: "done", title: "Mark done", systemImage: "checkmark.circle", group: "stands" },
    ...(isSnoozedActive(commitment, now) ? [{ id: "reopen", title: "End snooze", systemImage: "bell", group: "stands" }] : []),
    ...(done ? [] : [{ id: "snooze", title: "Snooze", systemImage: "clock", group: "stands", children: later.map(({ id, label }) => ({ id, title: label })) }]),
    ...(helper ? [{ id: "help", title: helpLabel(commitment), subtitle: `Opens your chat with ${helper.name}. You send it.`, systemImage: "square.and.pencil", group: "chat" }] : []),
    ...(source ? [{ id: "source", title: "Show in chat", systemImage: "text.bubble", group: "chat" }] : []),
    { id: "delete", title: "Delete", systemImage: "trash", destructive: true, group: "removes" },
  ];
  const act = (id: string) => {
    const snooze = later.find((option) => option.id === id);
    if (snooze) void move(commitment, { status: "snoozed", snoozed_until: snooze.at });
    else if (id === "done") void complete(commitment);
    else if (id === "reopen") void reopen(commitment);
    else if (id === "help" && helper) askAbout(commitment, helper);
    else if (id === "source" && source) openChat(source.id, commitment.source_message_id!);
    else if (id === "delete") confirmDeleteCommitment(commitment, onDeleted);
  };
  return { actions, act };
}
