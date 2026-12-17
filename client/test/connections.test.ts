import assert from "node:assert/strict";
import { test } from "node:test";
import type { Connected, Connection } from "../../server/src/contract.ts";
import { startingAccess, withAccess } from "../connections.ts";

const connected = (connection: Connection, account: string | null): Connected => ({ connection, name: connection, allows: "", logo: { path: "", color: null }, kind: "oauth", account, accounts: account ? [{ account }] : [] });

test("choosing an agent's apps starts from those connected, or from every one while none is", () => {
  assert.deepEqual(startingAccess([connected("gmail", "me@example.com"), connected("notion", null)]), ["gmail"]);
  assert.deepEqual(startingAccess([connected("gmail", null), connected("notion", null)]), ["gmail", "notion"]);
});

test("turning an app on or off for an agent changes only that app", () => {
  assert.deepEqual(withAccess(["gmail"], "notion", true), ["gmail", "notion"]);
  assert.deepEqual(withAccess(["gmail", "notion"], "gmail", false), ["notion"]);
  assert.deepEqual(withAccess(["gmail"], "gmail", false), []);
});
