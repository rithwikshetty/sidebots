import { Alert } from "react-native";
import type { Agent, Commitment, Connected, Fact, Job } from "@server/contract";
import { deleteConfirmation, deleteJobConfirmation, removeConnectionConfirmation, replaceKeyConfirmation } from "@client/confirmations";
import { disconnect } from "./api";
import { deleteAgent, deleteCommitment, deleteFact, removeConnection, removeJob } from "./state";

/** Tells the person something didn't work, with the reason when there is one. */
export function problem(title: string, failure: unknown): void {
  Alert.alert(title, failure instanceof Error ? failure.message : "Something went wrong.");
}

export function confirmFullAccess(agent: Agent, apply: () => void): void {
  Alert.alert(`Give ${agent.name} full access?`, "Sidebots will skip routine confirmations for this bot and its jobs, including sending messages and deleting files. You’ll still need to take over the browser for sensitive steps.", [
    { text: "Cancel", style: "cancel" },
    { text: "Give full access", style: "destructive", onPress: apply },
  ]);
}

/** Asks before deleting an agent, since nothing of it can be brought back. Its chat closes once it is gone. */
export function confirmDelete(agent: Agent): void {
  const { title, message, action, failed } = deleteConfirmation(agent);
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    {
      text: action,
      style: "destructive",
      onPress: () => void deleteAgent(agent.id).catch((failure) => problem(failed, failure)),
    },
  ]);
}

/** Asks before deleting a job, since it stops running and can't be brought back. `onDeleted` is called once it is gone. */
export function confirmDeleteJob(job: Job, onDeleted: () => void): void {
  const { title, message, action, failed } = deleteJobConfirmation(job);
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    {
      text: action,
      style: "destructive",
      onPress: () => void removeJob(job.agent_id, job.id).then(onDeleted, (failure) => problem(failed, failure)),
    },
  ]);
}

/** Asks before deleting a commitment, since it can't be brought back. Done is how one is finished with. `onDeleted` is called once it is gone. */
export function confirmDeleteCommitment(commitment: Commitment, onDeleted?: () => void): void {
  Alert.alert(`Delete "${commitment.title}"?`, "Your agents stop tracking it too, and this can't be undone.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete", style: "destructive", onPress: () => void deleteCommitment(commitment.id).then(onDeleted, (failure) => problem("Couldn't delete it", failure)) },
  ]);
}

/** Asks before deleting a fact, which every agent then goes without. `onDeleted` is called once it is gone. */
export function confirmDeleteFact(fact: Fact, onDeleted: () => void): void {
  Alert.alert(`Delete "${fact.key}"?`, "None of your agents will know it, and this can't be undone.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete", style: "destructive", onPress: () => void deleteFact(fact.id).then(onDeleted, (failure) => problem("Couldn't delete it", failure)) },
  ]);
}

/** Asks before replacing the key to a job's webhook. */
export function confirmReplaceKey(replace: () => void): void {
  const { title, message, action } = replaceKeyConfirmation;
  Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: action, style: "destructive", onPress: replace }]);
}

/** Asks before removing a connection, or one account from it. */
export function confirmRemoveConnection(connected: Connected, account?: string): void {
  const { title, message, action, failed } = removeConnectionConfirmation(connected, account);
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    {
      text: action,
      style: "destructive",
      onPress: () => void removeConnection(connected, account).catch((failure) => problem(failed, failure)),
    },
  ]);
}

/**
 * Asks before disconnecting from the computer, since the phone needs a new
 * code to pair again. `machine` is the computer's name. When the computer
 * can't be told, asks whether to disconnect the phone alone.
 */
export function confirmDisconnect(machine: string): void {
  const alone = (failure: unknown) =>
    Alert.alert("Couldn't tell your computer", `${failure instanceof Error ? failure.message : "Something went wrong."} If you disconnect anyway, ${machine} lists this phone until you remove it there.`, [
      { text: "Cancel", style: "cancel" },
      { text: "Disconnect anyway", style: "destructive", onPress: () => void disconnect(true) },
    ]);
  Alert.alert(`Disconnect from ${machine}?`, "Your agents and their chats stay on the computer. To reach them from this phone again, pair it with a new code.", [
    { text: "Cancel", style: "cancel" },
    { text: "Disconnect", style: "destructive", onPress: () => void disconnect().catch(alone) },
  ]);
}
