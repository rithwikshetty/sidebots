// Remote tool servers, as MCP has them: whether an address is one Sidebots
// reaches, how a server says its sign-in works, and the gateway a turn uses a
// server through. Claude Code and Codex are given the gateway's address on
// this computer with a pass that ends with the turn, and never the server's
// own token.

import { lookup, type LookupAddress } from "node:dns";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { BlockList, isIP, type AddressInfo, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

type Asked = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; signal?: AbortSignal };
/** Asks an address on the public internet. It follows no redirect. */
export type Reach = (url: string, asked: Asked) => Promise<Response>;

/** Why Sidebots won't use an address, in words for the person. */
class Unusable extends Error {}

// Every range that isn't the public internet's: this computer, its network, and what is set aside.
const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
// The parts of IPv6's public range that carry an IPv4 address or are set aside.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");

/** Whether an IP address is on the public internet. */
export const isPublic = (address: string): boolean => (isIP(address) === 6 ? PUBLIC_V6.check(address, "ipv6") && !PRIVATE.check(address, "ipv6") : isIP(address) === 4 && !PRIVATE.check(address, "ipv4"));

/** An address a person or a server gave, once it is one Sidebots may send to: https, with no name or password in it, on the public internet. */
export function publicAddress(text: string): URL {
  const url = URL.parse(text.trim());
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) throw new Unusable("Enter the server's full address, such as https://mcp.example.com/mcp.");
  if (url.protocol !== "https:") throw new Unusable("Sidebots only connects to servers over https.");
  if (url.username || url.password) throw new Unusable("Leave the name and password out of the address. You sign in on the server's own page.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host) ? !isPublic(host) : !host.includes(".") || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) throw new Unusable("Sidebots only connects to servers on the public internet, not on this computer or its network.");
  url.hash = "";
  return url;
}

type Resolve = (hostname: string, options: { all: true; family?: number }, done: (error: NodeJS.ErrnoException | null, found: LookupAddress[]) => void) => void;
/** Looks a name up and refuses it when any of its addresses isn't public. The connection goes to the very address that was checked, so a name can't change where it leads in between. */
export const publicLookup = (resolve: Resolve = lookup): LookupFunction => (hostname, options, done) =>
  resolve(hostname, { all: true, family: options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : options.family }, (error, found) => {
    if (error) return done(error, "");
    if (!found.length || !found.every(({ address }) => isPublic(address))) return done(new Unusable("Sidebots only connects to servers on the public internet, not on this computer or its network."), "");
    if (options.all) return done(null, found);
    done(null, found[0].address, found[0].family);
  });

const agent = new Agent({ keepAlive: true, lookup: publicLookup() });
export const reachPublic: Reach = (url, { method = "GET", headers = {}, body, signal }) =>
  new Promise((resolve, reject) => {
    const asking = httpsRequest(publicAddress(url), { agent, method, signal, headers: { ...headers, ...(body !== undefined && { "content-length": Buffer.byteLength(body) }) } }, (answer) => {
      const status = answer.statusCode ?? 502;
      const empty = status === 204 || status === 205 || status === 304;
      if (empty) answer.resume();
      try {
        resolve(new Response(empty ? null : (Readable.toWeb(answer) as ReadableStream), { status, headers: Object.entries(answer.headers).filter((each): each is [string, string] => typeof each[1] === "string") }));
      } catch (error) {
        answer.destroy();
        reject(error);
      }
    });
    asking.on("error", reject);
    asking.end(body);
  });

const ANSWER_CHARS = 256 * 1024;
/** What an answer says, until `enough` of it is read. One that goes on past the most a server's details take is cut off. */
async function textOf(response: Response, enough: (text: string) => boolean = () => false): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const reader = response.body?.getReader();
  while (reader && text.length <= ANSWER_CHARS && !enough(text)) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader?.cancel().catch(() => undefined);
  return text;
}

const INITIALIZE = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Sidebots", version: "1" } } });

/** Greets the server at an address with no sign-in. Answers whether it is open to anyone, and when it isn't, what it says of signing in. It fails when no MCP server is there. */
export async function greet(reach: Reach, url: string, signal: AbortSignal): Promise<{ open: boolean; challenge: string }> {
  const { host } = publicAddress(url);
  let response: Response;
  try {
    response = await reach(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: INITIALIZE, signal });
    if (response.status === 401) {
      await response.body?.cancel();
      return { open: false, challenge: response.headers.get("www-authenticate") ?? "" };
    }
    const says = (text: string) => /"protocolVersion"\s*:/.test(text);
    if (says(await textOf(response, says)) && response.ok) return { open: true, challenge: "" };
  } catch (error) {
    throw new Error(error instanceof Unusable ? error.message : `Couldn't reach ${host}. Check the address.`);
  }
  throw new Error(`There's no remote MCP server at that address. Check it against what ${host} gives.`);
}

/** How a person signs in to a server, as the server and whoever runs its sign-in say. */
export type SignInAt = { issuer: string; authorize: string; token: string; resource: string; scopes: string[]; namesIssuer: boolean; takesFile: boolean; register?: string };

const words = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);
const trimmed = (url: string) => url.replace(/\/$/, "");

/** The first of some addresses that answers with details `fit` takes. */
async function details(reach: Reach, urls: string[], signal: AbortSignal, fit: (said: Record<string, unknown>) => boolean): Promise<Record<string, unknown> | undefined> {
  for (const url of urls) {
    try {
      const response = await reach(publicAddress(url).href, { headers: { accept: "application/json" }, signal });
      const said: unknown = JSON.parse(await textOf(response));
      if (response.ok && said && typeof said === "object" && fit(said as Record<string, unknown>)) return said as Record<string, unknown>;
    } catch {
      if (signal.aborted) throw new Error("The server took too long to say how to sign in. Try again.");
    }
  }
  return undefined;
}

/**
 * Finds how to sign in to a server from its `challenge`, as MCP sets out: the
 * server names who runs its sign-in, and they say where each step is. What
 * the server says must be about its own address, and what they say about
 * themselves, so neither can stand in for another. A sign-in without PKCE is
 * refused, since Sidebots can keep no secret.
 */
export async function discover(reach: Reach, url: string, challenge: string, signal: AbortSignal): Promise<SignInAt> {
  const { origin, pathname, search, host } = new URL(url);
  const said = (name: string) => new RegExp(`\\b${name}="([^"]*)"`, "i").exec(challenge)?.[1];
  const about = said("resource_metadata");
  const covers = (resource: string | undefined) => {
    const of = resource === undefined ? null : URL.parse(resource);
    return of?.origin === origin && `${trimmed(pathname)}/`.startsWith(`${trimmed(of.pathname)}/`);
  };
  const server = await details(
    reach,
    [...(about ? [about] : []), `${origin}/.well-known/oauth-protected-resource${trimmed(pathname)}${search}`, `${origin}/.well-known/oauth-protected-resource`],
    signal,
    ({ resource }) => covers(words(resource)),
  );
  const issuer = list(server?.authorization_servers)[0] ?? origin;
  const at = URL.parse(issuer);
  const path = trimmed(at?.pathname ?? "");
  const signer = at && (await details(
    reach,
    [`${at.origin}/.well-known/oauth-authorization-server${path}`, `${at.origin}/.well-known/openid-configuration${path}`, ...(path ? [`${at.origin}${path}/.well-known/openid-configuration`] : [])],
    signal,
    (about) => trimmed(words(about.issuer) ?? "") === trimmed(issuer),
  ));
  const [authorize, token] = [words(signer?.authorization_endpoint), words(signer?.token_endpoint)];
  if (!signer || !authorize || !token || !list(signer.code_challenge_methods_supported).includes("S256")) throw new Error(`${host} doesn't offer a sign-in that Sidebots can use.`);
  const scopes = said("scope")?.split(" ").filter(Boolean) ?? list(server?.scopes_supported);
  const lasting = list(signer.scopes_supported).includes("offline_access") && !scopes.includes("offline_access");
  return {
    issuer: words(signer.issuer)!,
    authorize: publicAddress(authorize).href,
    token: publicAddress(token).href,
    resource: words(server?.resource) ?? url,
    scopes: [...scopes, ...(lasting ? ["offline_access"] : [])],
    namesIssuer: signer.authorization_response_iss_parameter_supported === true,
    takesFile: signer.client_id_metadata_document_supported === true,
    register: words(signer.registration_endpoint),
  };
}

/** Introduces Sidebots to whoever runs a server's sign-in, and answers the client id they give it. */
export async function register(reach: Reach, at: SignInAt, redirect: string, signal: AbortSignal): Promise<string> {
  const { host } = new URL(at.issuer);
  if (!at.register) throw new Error(`${host} only signs in apps it already knows, and Sidebots isn't one of them.`);
  const refused = new Error(`${host} wouldn't let Sidebots sign in.`);
  const response = await reach(publicAddress(at.register).href, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_name: "Sidebots", client_uri: "https://sidebots.app", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(at.scopes.length && { scope: at.scopes.join(" ") }) }),
    signal,
  }).catch(() => Promise.reject(refused));
  const given = await textOf(response).then((text) => JSON.parse(text) as Record<string, unknown> | null).catch(() => null);
  const client = words(given?.client_id);
  if (!response.ok || !client || (given?.token_endpoint_auth_method ?? "none") !== "none") throw refused;
  return client;
}

// What passes between a provider and a server besides the messages themselves. A provider's pass stays here, and a server's cookies and sign-in challenges do too.
const passed = (name: string) => ["accept", "content-type", "last-event-id", "retry-after"].includes(name) || name.startsWith("mcp-");
const BODY_BYTES = 25 * 1024 * 1024;

/**
 * The gateway a turn's provider uses its servers through, on this computer
 * only and apart from the server phones reach. `relay` sends a request on to
 * the server at a path when the pass it came with may use that server, and
 * otherwise answers nothing. It starts when a turn first needs it.
 */
export function createGateway(relay: (pass: string, path: string, asked: Asked) => Promise<Response | null>) {
  const respond = async (request: IncomingMessage, response: ServerResponse) => {
    const refuse = (status: number, why: string) => void response.writeHead(status, { "content-type": "text/plain" }).end(why);
    const pass = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    // A provider is no web page, and only a web page names where it came from.
    if (!pass || request.headers.origin !== undefined || !["GET", "POST", "DELETE"].includes(request.method!)) return refuse(404, "Not found.");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      chunks.push(chunk);
      if ((size += chunk.length) > BODY_BYTES) return refuse(413, "That is too much to send at once.");
    }
    const gone = new AbortController();
    response.on("close", () => gone.abort());
    const answer = await relay(pass, request.url!.slice(1), {
      method: request.method,
      headers: Object.fromEntries(Object.entries(request.headers).filter((each): each is [string, string] => passed(each[0]) && typeof each[1] === "string")),
      ...(size > 0 && { body: Buffer.concat(chunks) }),
      signal: gone.signal,
    });
    if (!answer) return refuse(404, "Not found.");
    if (answer.status === 401 || (answer.status >= 300 && answer.status < 400)) {
      await answer.body?.cancel();
      return refuse(502, answer.status === 401 ? "The server refused the sign-in." : "The server sent the request elsewhere, which Sidebots doesn't follow.");
    }
    response.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => passed(name))));
    if (!answer.body) return void response.end();
    response.flushHeaders();
    await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), response);
  };
  const server = createServer((request, response) => {
    respond(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, { "content-type": "text/plain" }).end("The server couldn't be reached.");
    });
  });
  server.unref();
  let listening: Promise<string> | undefined;
  return {
    /** Where the gateway is, once it listens. */
    origin: () =>
      (listening ??= once(server.listen(0, "127.0.0.1"), "listening").then(() => `http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  };
}
