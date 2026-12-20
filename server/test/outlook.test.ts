import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createConnections, CONNECTION_TOOLS } from "../src/connections.ts";
import { signInState } from "../src/contract.ts";
import { openStore } from "../src/store.ts";

const TOKEN = "https://login.microsoftonline.com/organizations/oauth2/v2.0/token";
const GRAPH = "https://graph.microsoft.com/v1.0/me";
const SCOPE = "Mail.Read Calendars.ReadBasic";
const account = "alex@example.com";
const tid = "11111111-1111-1111-1111-111111111111";
const oid = "22222222-2222-2222-2222-222222222222";
const otherId = "33333333-3333-3333-3333-333333333333";
const idToken = (claims: object) => `head.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
const window = { from: "2026-12-20T14:30+05:30", to: "2026-12-20T15:30+05:30" };

function setup(t: TestContext, request: typeof fetch) {
  const home = mkdtempSync(join(tmpdir(), "sidebots-outlook-"));
  const store = openStore(home);
  t.after(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const { id } = store.addPerson({ name: "Alex", provider: "claude", configDir: "/config/alex" });
  const clients = { microsoft: "work-client" };
  const connections = createConnections(store, clients, request);
  return { home, store, id, clients, connections };
}

test("Outlook binds the Microsoft code to the device, identity and original client and rotates only the requested account", async (t) => {
  const grants: URLSearchParams[] = [];
  const used: string[] = [];
  const { store, id, clients, connections } = setup(t, async (url, init) => {
    if (url === TOKEN) {
      const fields = new URLSearchParams(String(init?.body));
      grants.push(fields);
      if (fields.has("code")) {
        return Response.json({ access_token: "brief", expires_in: 5, refresh_token: "first", id_token: idToken({ tid, oid, preferred_username: account }), scope: "https://graph.microsoft.com/mail.read Calendars.ReadBasic" });
      }
      if (fields.get("refresh_token") === "other") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "renewed", expires_in: 3600, refresh_token: "second", scope: SCOPE });
    }
    used.push(new Headers(init?.headers).get("Authorization")!);
    return Response.json({ value: [] });
  });
  const page = connections.signIn(id, "outlook", { kind: "desktop", id: "mac" });
  const url = new URL(page.url);
  assert.equal(url.origin + url.pathname, "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
  assert.equal(page.redirect, "app.sidebots://oauth2redirect");
  const wrong = "app.sidebots:/oauth2redirect";
  const wrongPage = new URL(page.url);
  wrongPage.searchParams.set("redirect_uri", wrong);
  assert.throws(() => signInState({ url: wrongPage.href, redirect: wrong }, "outlook"), /verify/);
  assert.equal(url.searchParams.get("scope"), `openid profile email offline_access ${SCOPE}`);
  assert.equal(url.searchParams.get("prompt"), "select_account");
  assert.equal(signInState(page), signInState(page, "outlook"));
  assert.throws(() => signInState({ ...page, url: page.url.replace(".com/", ".com.example/") }, "outlook"), /verify/);
  assert.throws(() => signInState(page, "gmail"), /verify/);
  const reply = `${page.redirect}?code=once&state=${signInState(page)}`;
  await assert.rejects(connections.finish(id, "outlook", reply, "phone"), /run out/);
  await assert.rejects(connections.finish(id, "outlook", reply.replace(page.redirect, wrong), "mac"), /doesn't match/);
  const connected = await connections.finish(id, "outlook", reply, "mac");
  assert.equal(connected.account, account);
  assert.equal(connections.isMultiAccount("outlook"), true);
  assert.equal(grants[0].get("redirect_uri"), page.redirect);
  assert.equal(createHash("sha256").update(grants[0].get("code_verifier")!).digest("base64url"), url.searchParams.get("code_challenge"));
  assert.equal(grants[0].has("client_secret"), false);
  await assert.rejects(connections.finish(id, "outlook", reply, "mac"), /run out/);

  clients.microsoft = "different";
  store.setConnection(id, "outlook", { account: "other@example.com", token: "other" });
  assert.match(await connections.use(id, "outlook_search", { query: "", account: "other@example.com" }), /no longer connected/);
  assert.match(await connections.use(id, "outlook_search", { query: "", account: "missing@example.com" }), /No connected/);
  assert.deepEqual(used, []);
  assert.equal(await connections.use(id, "outlook_search", { query: "", account: account.toUpperCase() }), "No mail matches.");
  assert.equal(grants.at(-1)?.get("client_id"), "work-client");
  assert.equal(grants.at(-1)?.get("refresh_token"), "first");
  assert.equal(store.connection(id, "outlook", account)?.token, "second");
  assert.equal(store.connection(id, "outlook", account)?.identity, `${tid}:${oid}`);
  assert.deepEqual(used, ["Bearer renewed"]);
  assert.equal(connections.remove(id, "outlook", account).account, null);
});

test("Outlook refuses partial permissions, missing identities and unscoped renewals", async (t) => {
  let scope = "Mail.Read";
  let user: object = {};
  const { store, id, connections } = setup(t, async () => Response.json({ access_token: "brief", refresh_token: "lasting", scope, id_token: idToken(user) }));
  const connect = () => {
    const page = connections.signIn(id, "outlook", { kind: "phone", id: "phone" });
    return connections.finish(id, "outlook", `${page.redirect}?code=once&state=${signInState(page)}`, "phone");
  };
  await assert.rejects(connect(), /didn't allow/);
  scope = SCOPE;
  await assert.rejects(connect(), /identify/);
  for (user of [{ email: account, oid }, { email: account, tid }]) await assert.rejects(connect(), /identify/);
  assert.equal(connections.account(id, "outlook"), null);
  store.setConnection(id, "outlook", { account, token: "old" });
  scope = "Calendars.ReadBasic";
  assert.match(await connections.use(id, "outlook_search", { query: "" }), /no longer connected/);
  assert.equal(connections.account(id, "outlook"), null);
});

test("Outlook keeps the same default through renames and rejects email collisions across users or tenants", async (t) => {
  const used: string[] = [];
  let user = { tid, oid, email: account };
  let token = "first";
  const { store, id, connections } = setup(t, async (url, init) => {
    if (url === TOKEN) return Response.json({ access_token: token, refresh_token: `refresh-${token}`, scope: SCOPE, id_token: idToken(user) });
    used.push(new Headers(init?.headers).get("Authorization")!);
    return Response.json({ value: [] });
  });
  const connect = (claims: typeof user, access: string) => {
    user = claims;
    token = access;
    const page = connections.signIn(id, "outlook");
    return connections.finish(id, "outlook", `${page.redirect}?code=once&state=${signInState(page)}`);
  };
  await connect(user, "first");
  const other = "other@example.com";
  await connect({ tid, oid: otherId, email: other }, "other");
  await assert.rejects(connect({ tid: otherId, oid, email: account.toUpperCase() }, "collision"), /different account/);
  await assert.rejects(connect({ tid, oid: otherId, email: account }, "collision"), /different account/);
  assert.equal(store.connection(id, "outlook", account)?.token, "refresh-first");
  await connections.use(id, "outlook_search", { query: "" });
  const renamed = "new@example.com";
  const result = await connect({ tid, oid, email: renamed }, "renamed");
  assert.equal(result.account, renamed);
  assert.deepEqual(result.accounts, [{ account: renamed }, { account: other }]);
  assert.equal(store.connection(id, "outlook", renamed)?.token, "refresh-renamed");
  assert.match(await connections.use(id, "outlook_search", { query: "", account }), /No connected.*new@example.com/);
  await connections.use(id, "outlook_search", { query: "" });
  await connections.use(id, "outlook_search", { query: "", account: other });
  assert.deepEqual(used, ["Bearer first", "Bearer renamed", "Bearer other"]);
  assert.equal(connections.remove(id, "outlook", renamed).account, other);
});

test("Outlook refuses a refresh that names another user without replacing credentials or reading mail", async (t) => {
  const calls: string[] = [];
  const { store, id, connections } = setup(t, async (url) => {
    calls.push(String(url));
    return Response.json({ access_token: "other", refresh_token: "wrong", scope: SCOPE, id_token: idToken({ tid, oid: otherId }) });
  });
  store.setConnection(id, "outlook", { account, identity: `${tid}:${oid}`, token: "original" });
  assert.match(await connections.use(id, "outlook_search", { query: "" }), /different account/);
  assert.deepEqual(calls, [TOKEN]);
  assert.equal(store.connection(id, "outlook", account)?.token, "original");
});

function graph(t: TestContext, answer: (url: URL, init: RequestInit) => unknown) {
  const sent: URL[] = [];
  const { store, id, home, connections } = setup(t, async (input, init) => {
    if (input === TOKEN) return Response.json({ access_token: "work", scope: SCOPE });
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer work");
    assert.equal(init?.redirect, "error");
    const url = new URL(String(input));
    assert.ok(url.href.startsWith(`${GRAPH}/`));
    sent.push(url);
    const result = answer(url, init!);
    return result instanceof Response ? result : Response.json(result);
  });
  store.setConnection(id, "outlook", { account, token: "lasting" });
  return { sent, home, use: (tool: string, input: object, checkAllowed?: () => string | null) => connections.use(id, tool, input, { agentHome: home, checkAllowed }) };
}

test("Outlook search, read and bounded file download keep an invoice in the agent folder", async (t) => {
  const message = { id: "m+1", from: { emailAddress: { address: "billing@example.com" } }, subject: "Invoice", hasAttachments: true };
  const file = { "@odata.type": "#microsoft.graph.fileAttachment", id: "a/2", name: "../../invoice.pdf", size: 4, contentType: "application/pdf" };
  const { use, home, sent } = graph(t, (url, init) => {
    assert.equal(init.method, "GET");
    switch (url.pathname) {
      case "/v1.0/me/messages": return { value: [message], "@odata.nextLink": "https://other.example/next" };
      case "/v1.0/me/messages/m%2B1":
        assert.equal(new Headers(init.headers).get("Prefer"), 'outlook.body-content-type="text"');
        return { ...message, body: { contentType: "html", content: "<p>Total: £20</p>" } };
      case "/v1.0/me/messages/m%2B1/attachments": return { value: [file] };
      case "/v1.0/me/messages/m%2B1/attachments/a%2F2": return file;
      case "/v1.0/me/messages/m%2B1/attachments/a%2F2/$value": return new Response("%PDF");
      default: throw new Error(url.href);
    }
  });
  const query = "subject:invoice AND hasAttachments:true";
  assert.match(await use("outlook_search", { query, most: 200 }), /id m\+1.*billing@example.com.*More mail/s);
  assert.equal(sent[0].searchParams.get("$search"), JSON.stringify(query));
  assert.equal(sent[0].searchParams.get("$top"), "25");
  assert.match(await use("outlook_read", { id: message.id }), /attachment_id a\/2.*Total: £20/s);
  const download = { id: message.id, attachment_id: file.id };
  assert.match(await use("outlook_attachment", download), /attachments\/invoice.pdf/);
  assert.equal(readFileSync(join(home, "attachments/invoice.pdf"), "utf8"), "%PDF");
  file.size = 26 * 1024 * 1024;
  assert.match(await use("outlook_attachment", download), /25 MB/);
  assert.equal(sent.length, 6);
  assert.equal(await use("outlook_read", { id: message.id }, () => sent.length === 7 ? "Revoked" : null), "Revoked");
  assert.equal(sent.length, 7);
  assert.ok(CONNECTION_TOOLS.filter(({ connection }) => connection === "outlook").every((tool) => !tool.checked));
});

test("Outlook lists and downloads an inline-only receipt when hasAttachments is false", async (t) => {
  const file = { "@odata.type": "#microsoft.graph.fileAttachment", id: "screenshot", name: "receipt.png", contentType: "image/png", size: 3 };
  const { use, home } = graph(t, (url) => {
    if (url.pathname.endsWith("/messages/receipt")) return { id: "receipt", hasAttachments: false, body: { content: "See receipt below." } };
    if (url.pathname.endsWith("/attachments")) return { value: [{ ...file, isInline: true }] };
    if (url.pathname.endsWith("/attachments/screenshot")) return file;
    if (url.pathname.endsWith("/attachments/screenshot/$value")) return new Response("PNG");
    throw new Error(url.href);
  });
  assert.match(await use("outlook_read", { id: "receipt" }), /receipt.png.*attachment_id screenshot/);
  assert.match(await use("outlook_attachment", { id: "receipt", attachment_id: "screenshot" }), /attachments\/receipt.png/);
  assert.equal(readFileSync(join(home, "attachments/receipt.png"), "utf8"), "PNG");
});

test("Outlook calendarView requests instants, reports omitted events and rejects reversed windows", async (t) => {
  const { use, sent } = graph(t, () => ({
    value: [{ id: "occurrence", subject: "Review", start: { dateTime: "2026-12-20T09:00:00.0000000" }, end: { dateTime: "2026-12-20T10:00:00.0000000" } }],
    "@odata.nextLink": "more",
  }));
  assert.match(await use("outlook_events", window), /Review.*09:00:00Z to .*10:00:00Z.*occurrence.*More events/s);
  assert.equal(sent[0].pathname, "/v1.0/me/calendarView");
  assert.equal(sent[0].searchParams.get("startDateTime"), "2026-12-20T09:00:00.000Z");
  assert.match(await use("outlook_events", { from: window.to, to: window.from }), /after/);
  assert.equal(sent.length, 1);
});

test("Exchange free/busy matches by address, hides details and treats failed, incomplete, missing or ambiguous schedules as unknown", async (t) => {
  const schedules = ["alex", "pat", "kim", "lee", "sam", "jo", "tay"].map((name) => `${name}@example.com`);
  const { use, sent } = graph(t, (url, init) => {
    assert.equal(url.pathname, "/v1.0/me/calendar/getSchedule");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), {
      schedules, availabilityViewInterval: 15,
      startTime: { dateTime: "2026-12-20T09:00:00.000", timeZone: "UTC" },
      endTime: { dateTime: "2026-12-20T10:00:00.000", timeZone: "UTC" },
    });
    return { value: [
      { scheduleId: schedules[1], availabilityView: "0000" },
      { scheduleId: schedules[0].toUpperCase(), availabilityView: "0123", scheduleItems: [{ subject: "Private", location: "Secret" }] },
      { scheduleId: schedules[2], availabilityView: "0000", error: { message: "Private" } },
      { scheduleId: schedules[3], availabilityView: "00" },
      { scheduleId: schedules[4], availabilityView: "00?0" },
      { scheduleId: schedules[5], availabilityView: "0000" },
      { scheduleId: schedules[5], availabilityView: "1111" },
      { scheduleId: "unexpected@example.com", availabilityView: "0000" },
    ] };
  });
  const answer = await use("outlook_free_busy", { ...window, schedules });
  assert.match(answer, /alex@example.com: busy .*09:15:00.000Z to .*10:00:00.000Z/);
  assert.match(answer, /pat@example.com: free throughout/);
  for (const address of schedules.slice(2)) assert.ok(answer.includes(`${address}: unknown`));
  assert.doesNotMatch(answer, /Private|Secret|unexpected/);
  assert.match(await use("outlook_free_busy", { ...window, schedules: [] }), /1 to 20/);
  assert.equal(sent.length, 1);
});

test("the free/busy tool never forwards a Graph error containing private event data", async (t) => {
  const { use } = graph(t, () => Response.json({ error: { message: "Private" } }, { status: 403 }));
  const answer = await use("outlook_free_busy", { ...window, schedules: [account] });
  assert.match(answer, /unknown/);
  assert.doesNotMatch(answer, /Private/);
});
