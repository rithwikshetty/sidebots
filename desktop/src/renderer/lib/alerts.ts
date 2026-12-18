import type { Agent, Commitment, Connected, Fact, Job } from "@server/contract.ts";
import { deleteConfirmation, deleteJobConfirmation, removeConnectionConfirmation, replaceKeyConfirmation } from "@client/confirmations.ts";
import { confirm } from "../ui/Confirm.tsx";
import { showToast } from "../ui/Toast.tsx";
import { changeAgent, deleteAgent, deleteCommitment, deleteFact, removeConnection, removeJob, type AgentChanges } from "./store.ts";

/** Tells the person something didn't work, with the reason when there is one, in a toast. */
export function problem(title: string, failure: unknown): void {
  showToast({ title, description: failure instanceof Error ? failure.message : "Something went wrong.", problem: true });
}

/** Changes an agent, and tells the person in a toast when that didn't work. */
export function changeOrSay(agentId: string, changes: AgentChanges): void {
  changeAgent(agentId, changes).catch((failure) => problem("Couldn't change that", failure));
}

/** Asks before deleting an agent, since nothing of it can be brought back. Its chat closes once it is gone. */
export async function confirmDelete(agent: Agent): Promise<void> {
  const { title, message, action, failed } = deleteConfirmation(agent);
  if (await confirm({ title, message, action, destructive: true })) await deleteAgent(agent.id).catch((failure) => problem(failed, failure));
}

/** Asks before deleting a job, since it stops running and can't be brought back. */
export async function confirmDeleteJob(job: Job): Promise<void> {
  const { title, message, action, failed } = deleteJobConfirmation(job);
  if (await confirm({ title, message, action, destructive: true })) await removeJob(job.agent_id, job.id).catch((failure) => problem(failed, failure));
}

/** Asks before replacing the key to a job's webhook. Resolves to whether to go ahead. */
export const confirmReplaceKey = (): Promise<boolean> => {
  const { title, message, action } = replaceKeyConfirmation;
  return confirm({ title, message, action, destructive: true });
};

/** Asks before removing a connection, or one account from it. */
export async function confirmRemoveConnection(connected: Connected, account?: string): Promise<void> {
  const { title, message, action, failed } = removeConnectionConfirmation(connected, account);
  if (await confirm({ title, message, action, destructive: true })) await removeConnection(connected, account).catch((failure) => problem(failed, failure));
}

/** Asks before deleting a commitment, since it can't be brought back. Done is how one is finished with. */
export async function confirmDeleteCommitment(commitment: Commitment): Promise<void> {
  if (await confirm({ title: `Delete "${commitment.title}"?`, message: "Your agents stop tracking it too, and this can't be undone.", action: "Delete", destructive: true })) {
    await deleteCommitment(commitment.id).catch((failure) => problem("Couldn't delete it", failure));
  }
}

/** Asks before deleting a fact, which every agent then goes without. Resolves to whether it is gone. */
export async function confirmDeleteFact(fact: Fact): Promise<boolean> {
  if (!(await confirm({ title: `Delete "${fact.key}"?`, message: "None of your agents will know it, and this can't be undone.", action: "Delete", destructive: true }))) return false;
  return deleteFact(fact.id).then(() => true, (failure) => (problem("Couldn't delete it", failure), false));
}
