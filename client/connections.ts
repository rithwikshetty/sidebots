import type { Connected, ConnectionId } from "../server/src/contract.ts";

/** What is said about the accounts the person signs in to, where Settings lists them. */
export const ACCOUNTS_NOTE = "An app you connect is there for all your agents. You sign in on the app's own page, and what it gives Sidebots stays on your computer. To limit an agent, open App access in its settings.";

/** What is said of the tool servers the person adds, where Settings lists them. */
export const SERVERS_NOTE = "Add a remote MCP server by its address, and your agents can use its tools. Add only servers you trust, since your agents send them what they need to do their work.";

/** Said in place of what an app of the Mac's own allows, when the computer isn't a Mac. */
export const MAC_ONLY = "Available on Mac only";

/** The connections as Settings groups them: the accounts the person signs in to, the Mac's own apps, and the tool servers the person added. */
export function connectionGroups(connections: Connected[]): { cloud: Connected[]; local: Connected[]; servers: Connected[] } {
  const of = (kind: Connected["kind"]) => connections.filter((each) => each.kind === kind);
  return { cloud: of("oauth"), local: of("local"), servers: of("server") };
}

/**
 * What a connection has under its name: each account it is connected as, or
 * where a server is and whether the person is signed in to it. Each can be
 * removed, and `remove` names that for a screen reader. `account` is the one
 * to remove, where that isn't the whole connection.
 */
export function connectedAs({ kind, name, accounts }: Connected): { account?: string; words: string; remove: string }[] {
  if (kind === "server") return [{ words: accounts.length ? `Connected to ${accounts[0].account}` : "Not signed in", remove: `Remove ${name}` }];
  if (accounts.length === 1) {
    const { account, problem } = accounts[0];
    return [{ account, words: problem ? account : `Connected as ${account}`, remove: `Remove ${name}` }];
  }
  return accounts.map(({ account }, index) => ({ account, words: index === 0 ? `${account} · Default` : account, remove: `Remove ${account} from ${name}` }));
}

export function connectionProblem({ accounts }: Connected): string {
  return accounts.flatMap(({ account, problem }) => problem ? [`${account} · ${problem}`] : []).join("\n");
}

export function isGoogle({ connection }: Connected): boolean {
  return connection === "gmail" || connection === "calendar" || connection === "drive";
}

/** Whether the person can sign in to a connection with more than one account, as they can with Google's. */
export function takesAccounts({ kind, connection }: Connected): boolean {
  return kind === "oauth" && connection !== "notion";
}

export function accessNote({ available, kind, account }: Connected): string {
  if (available === false) return kind === "local" ? MAC_ONLY : "Setup required";
  return account === null ? "Not connected" : "Connected";
}

/** The apps an agent keeps as the person starts to choose them: those connected now, or every available one while none is. */
export function startingAccess(connections: Connected[]): ConnectionId[] {
  const usable = connections.filter((each) => each.available !== false);
  const connected = usable.filter((each) => each.account !== null);
  return (connected.length ? connected : usable).map((each) => each.connection);
}

/** The apps an agent may use once one of them is turned on or off for it. */
export function withAccess(allowed: ConnectionId[], connection: ConnectionId, on: boolean): ConnectionId[] {
  const others = allowed.filter((each) => each !== connection);
  return on ? [...others, connection] : others;
}
