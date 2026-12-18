// What is asked of the app from outside it. Siri, Control Center and the
// Action Button can ask it to dictate: the app opens the agent's chat and its
// composer starts listening. The Today widget and Siri show the agents, so
// they hear when what they show has changed. The native side is in
// modules/quick-actions, and the widget and the intents are in targets/activity.

import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { AgentWithLatest } from "@server/contract";
import { QuickActions } from "../../modules/quick-actions/src";
import { isPaired, onPairing } from "./api";
import { lastChat, openChat } from "./push";
import { onAgents, useAgents } from "./state";

// The agent to dictate to, "" for the one the person last wrote to, until that chat's composer starts listening.
let wanted: string | null = null;
const listeners = new Set<() => void>();

function want(agentId: string | null): void {
  wanted = agentId;
  listeners.forEach((listener) => listener());
}

function onWanted(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Runs `listen` once in the chat of the agent the person asked to dictate to. */
export function useDictationAsked(agentId: string, listen: () => void): void {
  const asked = useSyncExternalStore(onWanted, () => wanted === agentId);
  useEffect(() => {
    if (!asked) return;
    want(null);
    listen();
  }, [asked, listen]);
}

/** What the widget and Siri show of the agents. */
const shown = (agents: AgentWithLatest[]) =>
  JSON.stringify(agents.map(({ id, name, avatar_id, color, hidden, attention, next_job, failed_job }) => [id, name, avatar_id, color, hidden, attention?.id, attention?.ask, next_job?.id, next_job?.title, next_job?.next_at, failed_job?.id]));

/** The app's side of its quick actions, kept by the home screen. */
export function useQuickActions(): void {
  const agents = useAgents();
  const asked = useSyncExternalStore(onWanted, () => wanted);

  useEffect(() => {
    // The microphone only comes on while the app is in front, so a request that comes before then is taken as it gets there.
    const take = () => {
      if (AppState.currentState !== "active") return;
      const agentId = QuickActions.takeDictation();
      if (agentId !== null && isPaired()) want(agentId);
    };
    take();
    const asks = QuickActions.addListener("onDictate", take);
    const active = AppState.addEventListener("change", take);
    return () => {
      asks.remove();
      active.remove();
    };
  }, []);

  // The chat opens once the agents are here. A request for an agent that is gone is dropped.
  useEffect(() => {
    if (asked === null || agents.length === 0) return;
    const agentId = asked || lastChat(agents);
    if (!agents.some((agent) => agent.id === agentId)) return want(null);
    openChat(agentId);
    if (asked !== agentId) want(agentId);
  }, [asked, agents]);

  useEffect(() => {
    let last = "";
    const tell = (now: string) => {
      if (now === last) return;
      last = now;
      QuickActions.agentsChanged();
    };
    const changed = onAgents((each) => tell(shown(each)));
    const pairing = onPairing(() => tell(isPaired() ? "paired" : "unpaired"));
    return () => {
      changed();
      pairing();
    };
  }, []);
}
