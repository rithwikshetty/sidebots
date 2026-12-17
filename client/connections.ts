import type { Connected, Connection } from "../server/src/contract.ts";

/** What is said about the accounts the person signs in to, where Settings lists them. */
export const ACCOUNTS_NOTE = "An app you connect is there for all your agents. You sign in on the app's own page, and what it gives Sidebots stays on your computer. To limit an agent, open App access in its settings.";

/** Said in place of what an app of the Mac's own allows, when the computer isn't a Mac. */
export const MAC_ONLY = "Available on Mac only";

/** The connections as Settings groups them: the accounts the person signs in to, then the Mac's own apps. */
export function connectionGroups(connections: Connected[]): { cloud: Connected[]; local: Connected[] } {
  return { cloud: connections.filter((each) => each.kind === "oauth"), local: connections.filter((each) => each.kind === "local") };
}

/** Whether the person can sign in to a connection with more than one account, as they can with Google's. */
export function takesAccounts({ kind, connection }: Connected): boolean {
  return kind === "oauth" && connection !== "notion";
}

/** The apps an agent keeps as the person starts to choose them: those connected now, or every available one while none is. */
export function startingAccess(connections: Connected[]): Connection[] {
  const usable = connections.filter((each) => each.available !== false);
  const connected = usable.filter((each) => each.account !== null);
  return (connected.length ? connected : usable).map((each) => each.connection);
}

/** The apps an agent may use once one of them is turned on or off for it. */
export function withAccess(allowed: Connection[], connection: Connection, on: boolean): Connection[] {
  const others = allowed.filter((each) => each !== connection);
  return on ? [...others, connection] : others;
}
