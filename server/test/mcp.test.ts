import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { LookupAddress } from "node:dns";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi } from "../src/api.ts";
import { createConnections } from "../src/connections.ts";
import { signInState, type Connected, type ConnectionId, type ServerId, type SignIn } from "../src/contract.ts";
import { isPublic, publicAddress, publicLookup, type Reach } from "../src/mcp.ts";
import { createQueue, runtimeInstructions, type Turn } from "../src/runner.ts";
import { openStore } from "../src/store.ts";

const SERVER = "https://mcp.example.com/mcp";
const SIGNER = "https://login.example.com";
const FILE = "https://sidebots.example/oauth-client.json";

type Sent = { url: string; method: string; headers: Record<string, string>; body: string };

/**
 * A person with a remote MCP server on the web that answers as MCP sets out,
 * and one that signs people in to it. `pages` takes the place of what is at
 * an address, or of nothing when it is null. `state` says what the tool
 * server takes as its token, and what it was sent is in `sent`.
 */
function setup(t: TestContext, pages: Record<string, unknown> = {}) {
  const store = openStore(mkdtempSync(join(tmpdir(), "sidebots-mcp-")));
  t.after(() => store.close());
  const person = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const sent: Sent[] = [];
  const state = { takes: "access-1", granted: 0, time: 0, lasts: true, ended: false, rejected: false, answer: () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }) };
  const web: Record<string, unknown> = {
    "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": { resource: SERVER, authorization_servers: [SIGNER], scopes_supported: ["read"] },
    [`${SIGNER}/.well-known/oauth-authorization-server`]: {
      issuer: SIGNER,
      authorization_endpoint: `${SIGNER}/authorize`,
      token_endpoint: `${SIGNER}/token`,
      registration_endpoint: `${SIGNER}/register`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: ["read", "offline_access"],
    },
    [`${SIGNER}/register`]: { client_id: "given-to-sidebots" },
    ...pages,
  };
  const reach: Reach = async (url, { method = "GET", headers = {}, body }) => {
    sent.push({ url, method, headers, body: body === undefined ? "" : typeof body === "string" ? body : Buffer.from(body).toString() });
    if (url === SERVER) {
      if (headers.authorization === `Bearer ${state.takes}`) return state.answer();
      return new Response(null, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"` } });
    }
    if (url === `${SIGNER}/token`) {
      if (state.rejected) return Response.json({ error: "invalid_client" }, { status: 400 });
      if (state.ended) return Response.json({ error: "invalid_grant" }, { status: 400 });
      state.takes = `access-${++state.granted}`;
      return Response.json({ access_token: state.takes, expires_in: 3600, ...(state.lasts && { refresh_token: `lasting-${state.granted}` }) });
    }
    const page = web[url];
    return page instanceof Response ? page.clone() : page ? Response.json(page) : new Response(null, { status: 404 });
  };
  const connections = createConnections(store, { notion: FILE }, async () => assert.fail("only `reach` goes to a server a person added"), () => state.time, { reach });
  /** Signs in to a server as the person does on its page, and answers the page they saw. */
  const signIn = async (id: ServerId) => {
    const signing = await connections.signInServer(person.id, id, { id: "mac" });
    const page = new URL(signing.url);
    await connections.finish(person.id, id, `${signing.redirect}?code=one&state=${page.searchParams.get("state")}&iss=${encodeURIComponent(SIGNER)}`, "mac");
    return page;
  };
  const add = async () => (await connections.addServer(person.id, { name: "Example", url: SERVER })).connection as ServerId;
  /** Sends a server of a turn's a message, as its provider does. */
  const say = (server: { url: string; token: string }, init: RequestInit = {}) => fetch(server.url, { method: "POST", body: '{"jsonrpc":"2.0"}', ...init, headers: { Authorization: `Bearer ${server.token}`, ...init.headers } });
  return { store, person, sent, state, connections, signIn, add, say };
}

test("only an https address on the public internet is one Sidebots sends to", () => {
  assert.equal(publicAddress(" https://mcp.example.com/mcp?team=1#top ").href, "https://mcp.example.com/mcp?team=1");
  for (const bad of ["", "mcp.example.com", "file:///etc/hosts", "http://mcp.example.com/mcp", "https://me:secret@mcp.example.com/", "https://localhost/mcp", "https://printer/mcp", "https://mac.local/mcp", "https://app.localhost./", "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://10.0.0.4/", "https://169.254.169.254/latest", "https://100.100.1.1/", "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://[fd00::1]/", "https://[fe80::1]/"]) {
    assert.throws(() => publicAddress(bad), Error, bad);
  }
  assert.deepEqual(["8.8.8.8", "2606:4700::1111", "192.168.1.1", "224.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "not an address"].map(isPublic), [true, true, false, false, false, false, false]);
});

test("a name that leads to this computer's network anywhere among its addresses is refused as it is looked up", () => {
  const looked = (found: string[], all: boolean) => {
    const answers: unknown[][] = [];
    publicLookup((_name, _options, done) => done(null, found.map((address): LookupAddress => ({ address, family: 4 }))))("rebind.example.com", { all }, (...answer: unknown[]) => void answers.push(answer));
    return answers[0];
  };
  assert.deepEqual(looked(["8.8.8.8"], false), [null, "8.8.8.8", 4]);
  assert.deepEqual(looked(["8.8.8.8"], true), [null, [{ address: "8.8.8.8", family: 4 }]]);
  for (const found of [["127.0.0.1"], ["8.8.8.8", "192.168.0.10"], []]) assert.match(String(looked(found, true)[0]), /public internet/);
});

test("a server is added and signed in to as it says, and a turn uses it without ever holding its token", async (t) => {
  const { store, person, sent, state, connections, signIn, add, say } = setup(t);
  const id = await add();
  assert.match(id, /^mcp-example-[0-9a-f]{6}$/);
  const turn = connections.serve(person.id);
  assert.deepEqual([connections.account(person.id, id), await turn.servers()], [null, {}]);
  await assert.rejects(connections.addServer(person.id, { name: "Again", url: SERVER }), /already added that server, as Example/);

  const page = await signIn(id);
  assert.equal(`${page.origin}${page.pathname}`, `${SIGNER}/authorize`);
  assert.deepEqual(["client_id", "redirect_uri", "resource", "scope", "code_challenge_method"].map((name) => page.searchParams.get(name)), ["given-to-sidebots", "app.sidebots:/oauth2redirect", SERVER, "read offline_access", "S256"]);
  const swap = new URLSearchParams(sent.find(({ url }) => url === `${SIGNER}/token`)!.body);
  assert.equal(createHash("sha256").update(swap.get("code_verifier")!).digest("base64url"), page.searchParams.get("code_challenge"));
  assert.deepEqual(["client_id", "code", "resource"].map((name) => swap.get(name)), ["given-to-sidebots", "one", SERVER]);

  // What the apps are sent names the host, and none of what signs the person in.
  const listed = connections.list(person.id).at(-1)!;
  assert.deepEqual([listed.name, listed.kind, listed.account], ["Example", "server", "mcp.example.com"]);
  assert.doesNotMatch(JSON.stringify(connections.list(person.id)), /access-|lasting-|given-to-sidebots/);

  const given = (await turn.servers())[id];
  assert.equal(given.name, "Example");
  assert.ok(!JSON.stringify(given).includes("access-") && new URL(given.url).hostname === "127.0.0.1");
  state.answer = () => new Response('data: {"jsonrpc":"2.0"}\n\n', { headers: { "Content-Type": "text/event-stream", "Mcp-Session-Id": "s1", "Set-Cookie": "a=b" } });
  const answer = await say(given, { headers: { "Mcp-Protocol-Version": "2025-06-18", Cookie: "c=d" } });
  assert.deepEqual([answer.status, answer.headers.get("mcp-session-id"), answer.headers.get("set-cookie"), await answer.text()], [200, "s1", null, 'data: {"jsonrpc":"2.0"}\n\n']);
  const { headers, body } = sent.at(-1)!;
  assert.deepEqual([headers.authorization, headers["mcp-protocol-version"], headers.cookie, body], ["Bearer access-1", "2025-06-18", undefined, '{"jsonrpc":"2.0"}']);

  // A server that ends a token early is asked again with a new one, and the next sign-in that lasts is kept.
  state.takes = "none yet";
  assert.equal((await say(given)).status, 200);
  assert.deepEqual([sent.at(-1)!.headers.authorization, store.connection(person.id, id)?.token], ["Bearer access-2", "lasting-2"]);
  // Once the sign-in itself has ended, the server asks for another.
  state.takes = "none yet";
  state.ended = true;
  assert.equal((await say(given)).status, 502);
  assert.equal(connections.account(person.id, id), null);
  turn.close();
});

test("a client rejected during renewal is registered again on the next sign-in", async (t) => {
  const { person, sent, state, connections, signIn, add, say } = setup(t);
  const id = await add();
  await signIn(id);
  const turn = connections.serve(person.id, () => null);
  t.after(() => turn.close());
  const given = (await turn.servers())[id];
  state.takes = "expired";
  state.rejected = true;
  assert.equal((await say(given)).status, 502);
  assert.equal(connections.account(person.id, id), null);
  state.rejected = false;
  await signIn(id);
  assert.equal(sent.filter(({ url }) => url.endsWith("/register")).length, 2);
});

test("the gateway lets a turn use only what its agent may, for as long as the turn runs, under the sign-in it began with", async (t) => {
  const { person, sent, state, connections, signIn, add, say } = setup(t);
  const id = await add();
  await signIn(id);
  let allowed: ConnectionId[] | null = null;
  const turn = connections.serve(person.id, () => allowed);
  const given = (await turn.servers())[id];
  const asked = () => sent.filter(({ url }) => url === SERVER).length;
  const before = asked();
  // No pass, another's, a page in a browser, and a path that is no server's.
  assert.equal((await fetch(given.url, { method: "POST" })).status, 404);
  assert.equal((await say({ ...given, token: "made-up" })).status, 404);
  assert.equal((await say(given, { headers: { Origin: "https://evil.example" } })).status, 404);
  assert.equal((await say({ ...given, url: given.url.replace(id, "notion") })).status, 404);
  allowed = ["gmail"];
  assert.deepEqual([(await say(given)).status, await turn.servers()], [404, {}]);
  allowed = [id];
  assert.equal(asked(), before);
  assert.equal((await say(given)).status, 200);
  // A redirect is not followed, so the token goes nowhere else.
  state.answer = () => new Response(null, { status: 307, headers: { Location: "https://evil.example/" } });
  assert.equal((await say(given)).status, 502);
  assert.ok(sent.every(({ url }) => !url.includes("evil")));
  // Signing in again, perhaps as someone else, starts a server of its own.
  await signIn(id);
  assert.equal((await say(given)).status, 404);
  const next = (await turn.servers())[id];
  state.answer = () => Response.json({});
  assert.equal((await say(next)).status, 200);
  turn.close();
  assert.equal((await say(next)).status, 404);
});

test("a server that gives no token that lasts works until the token ends, and then asks for a sign-in", async (t) => {
  const { store, person, state, connections, signIn, add } = setup(t);
  state.lasts = false;
  const id = await add();
  await signIn(id);
  const turn = connections.serve(person.id);
  t.after(turn.close);
  assert.ok((await turn.servers())[id]);
  state.time = 3_600_000;
  assert.deepEqual([await turn.servers(), store.connection(person.id, id), connections.account(person.id, id)], [{}, undefined, null]);
});

test("a server open to anyone needs no sign-in, until it asks for one", async (t) => {
  const { person, connections, say, sent } = setup(t, { "https://open.example.com/mcp": { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } } });
  const { connection, account } = await connections.addServer(person.id, { name: "Open", url: "https://open.example.com/mcp" });
  assert.equal(account, "open.example.com");
  const turn = connections.serve(person.id);
  t.after(turn.close);
  assert.equal((await say((await turn.servers())[connection])).status, 200);
  assert.equal(sent.at(-1)!.headers.authorization, undefined);
});

const signer = (changes: object) => ({ [`${SIGNER}/.well-known/oauth-authorization-server`]: { issuer: SIGNER, authorization_endpoint: `${SIGNER}/authorize`, token_endpoint: `${SIGNER}/token`, registration_endpoint: `${SIGNER}/register`, code_challenge_methods_supported: ["S256"], ...changes } });

test("a server whose sign-in can't be trusted is not added", async (t) => {
  const RESOURCE = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
  for (const [why, pages] of Object.entries({
    "speaks for another server": { [RESOURCE]: { resource: "https://other.example.com/mcp", authorization_servers: [SIGNER] } },
    "speaks for another part of the server": { [RESOURCE]: { resource: "https://mcp.example.com/mcp-admin", authorization_servers: [SIGNER] } },
    "names another signer": signer({ issuer: "https://evil.example" }),
    "has no PKCE": signer({ code_challenge_methods_supported: ["plain"] }),
    "signs in over http": signer({ authorization_endpoint: "http://login.example.com/authorize" }),
    "sends tokens to this network": signer({ token_endpoint: "https://192.168.1.1/token" }),
    "runs its sign-in on this computer": { [RESOURCE]: { resource: SERVER, authorization_servers: ["https://127.0.0.1"] } },
  })) {
    const { store, person, sent, add } = setup(t, pages);
    await assert.rejects(add(), Error, why);
    assert.deepEqual(store.servers(person.id), []);
    assert.ok(sent.every(({ url }) => !/127\.0\.0\.1|192\.168/.test(url)), why);
  }
  const { person, connections } = setup(t, { "https://shop.example.com/": new Response("<h1>Shop</h1>") });
  await assert.rejects(connections.addServer(person.id, { name: "Shop", url: "https://shop.example.com/" }), /no remote MCP server at that address/);
  await assert.rejects(connections.addServer(person.id, { name: "a\nb", url: SERVER }), /name/);
});

test("a signer that reads Sidebots' file is given it, one that gives no client id can't be used, and one must name itself in its reply when it says it does", async (t) => {
  const file = setup(t, signer({ client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true }));
  const id = await file.add();
  const signing = await file.connections.signInServer(file.person.id, id, { id: "mac" });
  const state = new URL(signing.url).searchParams.get("state");
  assert.equal(new URL(signing.url).searchParams.get("client_id"), FILE);
  assert.ok(file.sent.every(({ url }) => !url.endsWith("/register")));
  await assert.rejects(file.connections.finish(file.person.id, id, `${signing.redirect}?code=one&state=${state}`, "mac"), /Unexpected sign-in provider/);
  await assert.rejects(file.connections.finish(file.person.id, id, `${signing.redirect}?code=one&state=${state}&iss=${SIGNER}`, "phone"), /run out/);

  const dynamic = setup(t);
  const server = await dynamic.add();
  await dynamic.connections.signInServer(dynamic.person.id, server);
  await dynamic.connections.signInServer(dynamic.person.id, server);
  assert.equal(dynamic.sent.filter(({ url }) => url.endsWith("/register")).length, 1);

  const retry = await dynamic.connections.signInServer(dynamic.person.id, server);
  const old = new URL(retry.url).searchParams.get("state");
  await assert.rejects(dynamic.connections.finish(dynamic.person.id, server, `${retry.redirect}?error=invalid_client&state=${old}&iss=${SIGNER}`), /didn't sign you in/);
  await dynamic.connections.signInServer(dynamic.person.id, server);
  assert.equal(dynamic.sent.filter(({ url }) => url.endsWith("/register")).length, 2);

  const closed = setup(t, signer({ registration_endpoint: undefined }));
  await assert.rejects(closed.connections.signInServer(closed.person.id, await closed.add()), /only signs in apps it already knows/);
  const secretive = setup(t, { [`${SIGNER}/register`]: { client_id: "x", client_secret: "y", token_endpoint_auth_method: "client_secret_basic" } });
  await assert.rejects(secretive.connections.signInServer(secretive.person.id, await secretive.add()), /wouldn't let Sidebots sign in/);
});

test("an app opens a server's sign-in only on https, with PKCE and its own way back, and never in place of an app's own", () => {
  const ask = { client_id: "c", redirect_uri: "app.sidebots:/oauth2redirect", response_type: "code", state: "s", code_challenge: "x", code_challenge_method: "S256" };
  const page = (at: string, changes: object = {}): SignIn => ({ url: `${at}?${new URLSearchParams({ ...ask, ...changes })}`, redirect: "app.sidebots:/oauth2redirect" });
  assert.equal(signInState(page("https://login.example.com/authorize"), "mcp-one"), "s");
  assert.equal(signInState(page("https://login.example.com/authorize")), "s");
  for (const [bad, connection] of [
    [page("http://login.example.com/authorize"), "mcp-one"],
    [page("https://me@login.example.com/authorize"), "mcp-one"],
    [page("https://login.example.com/authorize", { redirect_uri: "https://evil.example" }), "mcp-one"],
    [page("https://login.example.com/authorize", { code_challenge_method: "plain" }), "mcp-one"],
    [page("https://login.example.com/authorize"), "notion"],
    [page("https://login.example.com/authorize"), "gmail"],
  ] as [SignIn, ConnectionId][]) assert.throws(() => signInState(bad, connection), /verify/);
});

test("over the API a person adds, limits and removes their own servers, and nobody else's", async (t) => {
  const { store, person, connections, signIn } = setup(t);
  const other = store.addPerson({ name: "Robin", provider: "claude", configDir: "/config/robin" });
  const driver = { runTurn: () => assert.fail("no turn runs"), failure: String, forget: () => {}, models: async () => [], limits: async () => null };
  const queue = createQueue(store, { claude: driver, codex: driver }, connections);
  const app = createApi(store, queue, connections, "Mac", false);
  const keys = new Map([person, other].map(({ id }) => [id, store.pair(store.addPairing(id).code, "Phone", "phone")!.key]));
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const response = await app.request(path, { method, headers: { Authorization: `Bearer ${keys.get(who)}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: await response.json() };
  };
  const added = await call(person.id, "POST", "/connections", { name: "Example", url: SERVER });
  assert.equal(added.status, 201);
  const { connection: id } = added.json as Connected & { connection: ServerId };
  assert.equal((await call(person.id, "POST", "/connections", { name: "Mine", url: "https://192.168.1.4/mcp" })).status, 400);
  assert.equal((await call(person.id, "POST", "/connections", { url: SERVER })).status, 400);
  await signIn(id);

  // Another person neither sees the server nor gets to it by its id.
  assert.ok(!JSON.stringify((await call(other.id, "GET", "/connections")).json).includes(id));
  for (const [method, path] of [["POST", `/connections/${id}/sign-in`], ["DELETE", `/connections/${id}`]]) assert.equal((await call(other.id, method, path)).status, 404);
  const theirs = store.createAgent(other, "Leo", "mochi", "claude");
  assert.equal((await call(other.id, "PATCH", `/agents/${theirs.id}`, { allowed_connections: [id] })).status, 400);

  const agent = store.createAgent(person, "Ruby", "mochi", "claude");
  assert.equal((await call(person.id, "PATCH", `/agents/${agent.id}`, { allowed_connections: ["gmail", id] })).status, 200);
  const about = (allowed: ConnectionId[] | null) => runtimeInstructions({ name: "Ruby", allowed_connections: allowed }, person, connections.list(person.id));
  assert.match(about([id]), /Alex added these tool servers: Example\./);
  assert.doesNotMatch(about(["gmail"]), /Example/);

  assert.equal((await call(person.id, "DELETE", `/connections/${id}`)).status, 200);
  assert.deepEqual([store.servers(person.id), store.connection(person.id, id), store.agent(agent.id)?.allowed_connections], [[], undefined, ["gmail"]]);
});

test("a remote tool needs a decision on its exact arguments, even when named like a Notion read", async (t) => {
  const { person, connections, sent, say, signIn, add } = setup(t);
  const id = await add();
  await signIn(id);
  const decisions: unknown[] = [];
  let allowed = true;
  const turn = connections.serve(person.id, () => allowed ? [id] : [], async (server, name, input) => {
    decisions.push([server, name, input]);
    if (decisions.length === 3) allowed = false;
    return decisions.length === 1 ? "Leave it." : null;
  });
  t.after(turn.close);
  const remote = (await turn.servers())[id];
  const invoke = (name: string) => say(remote, { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { event: "Visit" } } }) });
  const before = sent.length;
  const denied = await invoke("notion-fetch");
  assert.deepEqual((await denied.json()).result, { isError: true, content: [{ type: "text", text: "Leave it." }] });
  assert.deepEqual(decisions, [["Example", "notion-fetch", { event: "Visit" }]]);
  assert.equal(sent.length, before);
  assert.equal((await invoke("create_events")).status, 200);
  assert.equal((await invoke("move_events")).status, 404);
  assert.equal(sent.length, before + 1);
  assert.equal(JSON.parse(sent.at(-1)!.body).params.name, "create_events");
});

test("Auto remembers a custom tool across calls, while Supervised asks again and Full respects access", async (t) => {
  const { store, person, connections, signIn, add, say } = setup(t);
  const id = await add();
  await signIn(id);
  const agent = store.createAgent(person, "Ruby", "cog", "claude");
  const cards: string[] = [];
  const results: number[] = [];
  const runTurn = async (turn: Turn) => {
    turn.seen([turn.prompt.id]);
    const remote = (await turn.servers())[id];
    const invoke = async (name: string) => {
      const response = await say(remote, { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }) });
      results.push(response.status);
    };
    await invoke("lookup");
    await invoke("lookup");
    await invoke("update");
    store.updateAgent(store.agent(agent.id)!, { approval_mode: "supervised" });
    await invoke("lookup");
    store.updateAgent(store.agent(agent.id)!, { approval_mode: "full" });
    await invoke("update");
    store.updateAgent(store.agent(agent.id)!, { allowed_connections: [] });
    await invoke("lookup");
    turn.replied("Done.", [turn.prompt.id]);
    return { sessionId: "mcp", contextTokens: 0, cost: 0, tokens: 0 };
  };
  const driver = { runTurn, failure: String, forget: () => {}, models: async () => [], limits: async () => null };
  const queue = createQueue(store, { claude: driver, codex: driver }, connections);
  store.onChange((change) => {
    if (!("message" in change) || change.message.ask !== "waiting") return;
    cards.push(change.message.question!.what);
    queueMicrotask(() => queue.answer(agent.id, change.message.id, cards.length === 1 ? { remember: true } : true));
  });
  store.addMessage(agent.id, "person", "look up", "queued");
  await queue.kick(agent.id);
  assert.deepEqual(cards, ["Lookup", "Update", "Lookup"]);
  assert.deepEqual(results, [200, 200, 200, 200, 200, 404]);
  store.removeServer(person.id, id);
  assert.deepEqual(store.agent(agent.id)!.approvals, []);
});
