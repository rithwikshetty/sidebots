import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTIONS, type Connected, type Connection } from "../../server/src/contract.ts";
import { removeConnectionConfirmation } from "../confirmations.ts";
import { accessNote, connectedAs, connectionGroups, connectionProblem, startingAccess, takesAccounts, withAccess } from "../connections.ts";

const connected = (connection: Connection, account: string | null): Connected => ({ connection, name: connection, allows: "", logo: { path: "", color: null }, kind: "oauth", account, accounts: account ? [{ account }] : [] });

test("choosing an agent's apps starts from those connected, or from every one while none is", () => {
  assert.deepEqual(startingAccess([connected("gmail", "me@example.com"), connected("notion", null)]), ["gmail"]);
  assert.deepEqual(startingAccess([connected("gmail", null), connected("notion", null)]), ["gmail", "notion"]);
});

test("Outlook supports multiple accounts and stays out of agent access until configured", () => {
  const outlook = connected("outlook", null);
  const unavailable = { ...outlook, available: false };
  assert.equal(accessNote(unavailable), "Setup required");
  assert.deepEqual(startingAccess([unavailable]), []);
  assert.equal(accessNote(outlook), "Not connected");
  assert.equal(takesAccounts(outlook), true);
  assert.deepEqual(startingAccess([outlook]), ["outlook"]);
  assert.equal(accessNote(connected("outlook", "work@example.com")), "Connected");
});

test("turning an app on or off for an agent changes only that app", () => {
  assert.deepEqual(withAccess(["gmail"], "notion", true), ["gmail", "notion"]);
  assert.deepEqual(withAccess(["gmail", "notion"], "gmail", false), ["notion"]);
  assert.deepEqual(withAccess(["gmail"], "gmail", false), []);
});

const server = (account: string | null): Connected => ({ ...connected("gmail", account), connection: "mcp-linear-1a2b3c", name: "Linear", kind: "server" });

test("a tool server the person added has a group of its own, and says where it is and whether they are signed in", () => {
  const groups = connectionGroups([connected("gmail", null), { ...connected("notes", null), kind: "local" }, server(null)]);
  assert.deepEqual([groups.cloud, groups.local, groups.servers].map((group) => group.map((each) => each.connection)), [["gmail"], ["notes"], ["mcp-linear-1a2b3c"]]);
  assert.deepEqual(connectedAs(server(null)), [{ words: "Not signed in", remove: "Remove Linear" }]);
  assert.deepEqual(connectedAs(server("mcp.linear.app")), [{ words: "Connected to mcp.linear.app", remove: "Remove Linear" }]);
  assert.equal(takesAccounts(server(null)), false);
  assert.match(removeConnectionConfirmation(server(null)).message, /forgets its address/);
  assert.deepEqual(withAccess(["gmail"], "mcp-linear-1a2b3c", true), ["gmail", "mcp-linear-1a2b3c"]);
});

test("each account of an app is named, with the first as the default when there are more", () => {
  assert.deepEqual(connectedAs(connected("gmail", null)), []);
  assert.deepEqual(connectedAs(connected("gmail", "me@example.com")), [{ account: "me@example.com", words: "Connected as me@example.com", remove: "Remove gmail" }]);
  assert.deepEqual(connectedAs({ ...connected("gmail", "a@example.com"), accounts: [{ account: "a@example.com" }, { account: "b@example.com" }] }).map((each) => [each.words, each.remove]), [["a@example.com · Default", "Remove a@example.com from gmail"], ["b@example.com", "Remove b@example.com from gmail"]]);
});

test("removing a Google app or one account warns about related replies and managed downloads", () => {
  for (const connection of ["gmail", "calendar", "drive"] as const) {
    const app = connected(connection, "me@example.com");
    const single = removeConnectionConfirmation(app, app.account!);
    const multiple = removeConnectionConfirmation({ ...app, accounts: [...app.accounts, { account: "work@example.com" }] }, "work@example.com");
    assert.equal(single.title, `Remove ${connection}?`);
    assert.equal(multiple.title, "Remove work@example.com?");
    for (const prompt of [single, multiple]) assert.match(prompt.message, /Sidebots will clear related replies and downloads it manages/);
  }
  assert.doesNotMatch(removeConnectionConfirmation(connected("outlook", "office@example.com")).message, /replies|downloads/);
  assert.doesNotMatch(removeConnectionConfirmation(connected("notion", "workspace")).message, /replies|downloads/);
});

test("a failed Drive account shows how to fix access in both clients", () => {
  const drive = connected("drive", "me@example.com");
  drive.accounts[0].problem = "Enable drive.googleapis.com";
  assert.equal(connectionProblem(drive), "me@example.com · Enable drive.googleapis.com");
  assert.doesNotMatch(connectedAs(drive)[0].words, /Connected as/);
});

test("Apple Calendar is a Mac switch with its own agent access, separate from Google Calendar", () => {
  const apple: Connected = { ...connected("apple_calendar", "On this Mac"), ...CONNECTIONS.apple_calendar };
  const google = connected("calendar", "me@example.com");
  const groups = connectionGroups([google, apple]);
  assert.deepEqual(groups.local, [apple]);
  assert.deepEqual(groups.cloud, [google]);
  assert.deepEqual(withAccess(startingAccess([google, apple]), "calendar", false), ["apple_calendar"]);
  assert.deepEqual(startingAccess([google, { ...apple, available: false }]), ["calendar"]);
});
