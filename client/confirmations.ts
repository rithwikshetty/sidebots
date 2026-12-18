import type { Agent, Connected, Job } from "../server/src/contract.ts";

/** What an app asks before it does something that can't be undone: the question, what is lost, the word on the button that goes ahead, and what to say when going ahead fails. */
export type Confirmation = { title: string; message: string; action: string; failed: string };

/** Asked before deleting an agent, since nothing of it can be brought back. */
export function deleteConfirmation(agent: Agent): Confirmation {
  return { title: `Delete ${agent.name}?`, message: "Its chat, its memory, its jobs and its files are removed for good.", action: "Delete", failed: "Couldn't delete it" };
}

/** Asked before deleting a job, since it stops running and can't be brought back. */
export function deleteJobConfirmation(job: Job): Confirmation {
  return { title: `Delete "${job.title}"?`, message: "It stops running, and this can't be undone.", action: "Delete", failed: "Couldn't delete it" };
}

/** Asked before replacing the key to a job's webhook, since whatever sends with the one it has is shut out. */
export const replaceKeyConfirmation: Confirmation = { title: "Replace the key?", message: "The key it has stops working at once, so give the new one to whatever calls this job.", action: "Replace key", failed: "Couldn't make a key" };

/** Asked before removing a connection, or one account from a multi-account connection. */
export function removeConnectionConfirmation(connected: Connected, account?: string): Confirmation {
  if (account && connected.accounts.length > 1) {
    return { title: `Remove ${account}?`, message: `Your agents will no longer use ${account} in ${connected.name}.`, action: "Remove", failed: "Couldn't remove it" };
  }
  if (connected.kind === "server") {
    return { title: `Remove ${connected.name}?`, message: "None of your agents can use its tools, and Sidebots forgets its address and your sign-in.", action: "Remove", failed: "Couldn't remove it" };
  }
  return { title: `Remove ${connected.name}?`, message: "None of your agents can use it until you connect it again.", action: "Remove", failed: "Couldn't remove it" };
}
