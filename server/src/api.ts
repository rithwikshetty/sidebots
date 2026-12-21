// The api owns the HTTP routes and works out which paired device is asking, and whose it is.

import { createReadStream, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { APPROVAL_MODES, COLOR, CONNECTIONS, CONTRACT_HEADER, CONTRACT_VERSION, FACT_CATEGORIES, INSTRUCTIONS_CHARS, KEEPALIVE_MS, MESSAGE_BYTES, PROVIDERS, SHARED_MEMORY_CHARS, avatarStateOf, catalogFor, effortMoved, isServer, scheduleProblem } from "./contract.ts";
import type { ApprovalMode, BrowserResult, ConnectionId, Effort, FactCategory, JobFields, Paired, Provider, PushToken, Schedule, StreamEvent } from "./contract.ts";
import type { Connections } from "./connections.ts";
import type { AgentChanges, Device, Person, Store } from "./store.ts";
import { relatedWords } from "./apple.ts";
import { whatsAppTranscript } from "./zip.ts";
import { checkUpdate } from "./programs.ts";
import { createVoice } from "./voice.ts";
import type { Queue } from "./runner.ts";
import { CALL_BYTES, readCall, senderKey } from "./triggers.ts";

// A token of Apple's as the phone reports it, in hex: 32 bytes for a phone today and 128 for a Live Activity, with room for Apple to lengthen either.
const DEVICE_TOKEN = /^[0-9a-f]{64,512}$/;
// An app's bundle identifier, as Apple allows it.
const BUNDLE_ID = /^[A-Za-z0-9.-]{1,155}$/;
const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

/** Where Apple delivers to a phone, as the phone sent it, or nothing when it isn't one. */
function pushToken({ token, environment, app }: Partial<PushToken>): PushToken | undefined {
  if (!token || !DEVICE_TOKEN.test(token) || (environment !== "sandbox" && environment !== "production") || (app !== undefined && !BUNDLE_ID.test(app))) return undefined;
  return app === undefined ? { token, environment } : { token, environment, app };
}
const NOT_A_PUSH_TOKEN = "A push token comes with its push service, and the app it is for when the app says.";

/** A job as the person sets it, from a request's body: its title, instructions, schedule, condition and enabled state, each left out when the body has none. */
function jobFields({ title, what, schedule, gmail_query, meeting_minutes, meeting_ended_minutes, unanswered_days, enabled }: Record<string, unknown>): Partial<JobFields> {
  return {
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof what === "string" ? { what: what.replaceAll("\r\n", "\n") } : {}),
    ...(gmail_query === null || typeof gmail_query === "string" ? { gmail_query } : {}),
    ...(meeting_minutes === null || typeof meeting_minutes === "number" ? { meeting_minutes } : {}),
    ...(meeting_ended_minutes === null || typeof meeting_ended_minutes === "number" ? { meeting_ended_minutes } : {}),
    ...(unanswered_days === null || typeof unanswered_days === "number" ? { unanswered_days } : {}),
    ...(schedule && typeof schedule === "object" ? { schedule: schedule as Schedule } : {}),
    ...(typeof enabled === "boolean" ? { enabled } : {}),
  };
}

/** What a request's `Authorization` header carries under a scheme, as in `Bearer <key>`. */
function credential(header: string | undefined, scheme: string): string | undefined {
  return header?.startsWith(`${scheme} `) ? header.slice(scheme.length + 1) : undefined;
}

/**
 * `machine` is the name of the machine the server runs on, which a phone shows
 * once it has paired. `pushes` says whether the server sends through a relay,
 * without which it can't end a Live Activity.
 */
export function createApi(store: Store, queue: Queue, connections: Connections, machine: string, pushes: boolean, voice = createVoice(store, queue)) {
  const app = new Hono<{ Variables: { person: Person; device: Device } }>();

  /** Every answer says which version of the contract the server speaks, so the app can tell which side to update. */
  app.use(async (c, next) => {
    c.header(CONTRACT_HEADER, String(CONTRACT_VERSION));
    await next();
  });

  /**
   * Pairs a device that brings a code made by `pair`. It is the one route a
   * device can call without a key. An app on another version of the contract
   * is refused before the code is used, so the code still works once one side
   * is updated. An app that sends no version counts as older. `kind` says
   * whether the device is a phone or the desktop app, and one that names none
   * is a phone. `replaces` is the hash of the key of a pairing the device had
   * and lost, which this one takes the place of.
   */
  app.post("/pair", async (c) => {
    if (Number(c.req.header(CONTRACT_HEADER)) !== CONTRACT_VERSION) {
      return c.json({ error: "This app and Sidebots on this computer speak different versions. Update the older one." }, 409);
    }
    const code = credential(c.req.header("Authorization"), "Pairing");
    const { name, kind = "phone", replaces } = await c.req.json<{ name?: string; kind?: string; replaces?: string }>();
    if (kind !== "phone" && kind !== "desktop") return c.json({ error: "A device is a phone or a desktop." }, 400);
    const keys = code && store.pair(code, name?.trim() || (kind === "phone" ? "Phone" : "Desktop"), kind, replaces);
    if (!keys) return c.json({ error: "That code has been used or has run out. Make a new one on the computer." }, 401);
    const paired: Paired = { ...keys, machine };
    return c.json(paired, 201);
  });

  /**
   * Takes a call to a job's webhook, from a sender that proves itself with the
   * key made for that job and has no other way in. The call waits for the
   * job's next run, which starts at once when none is under way. The body is
   * read only after the key is known to be right. A repeat of a call, and one
   * the job's filter leaves out, is answered as taken so it isn't sent again.
   */
  app.post(
    "/hooks/:job",
    async (c, next) => {
      const key = senderKey(c.req.header("Authorization"));
      if (!key || !store.webhookJob(c.req.param("job"), key)) return c.json({ error: "That key doesn't open this webhook." }, 401);
      await next();
    },
    bodyLimit({ maxSize: CALL_BYTES, onError: (c) => c.json({ error: `A call holds up to ${CALL_BYTES / 1024} KB.` }, 413) }),
    async (c) => {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      // The job or its key may have changed while the body came in.
      const job = store.webhookJob(c.req.param("job"), senderKey(c.req.header("Authorization"))!);
      if (job?.schedule.type !== "webhook") return c.json({ error: "That key doesn't open this webhook." }, 401);
      const call = readCall(job.schedule.filter, (name) => c.req.header(name), bytes);
      if (call === "unreadable") return c.json({ error: "A call's body is text, such as JSON." }, 400);
      if (call === "filtered") return c.json({ status: "filtered" });
      const status = store.addCall(job.id, call.event, call.named, Date.now());
      if (status === "full") return c.json({ error: "Too many calls wait for this job. Send it again later." }, 429, { "Retry-After": "300" });
      if (status === "queued") void queue.kick(job.agent_id);
      return c.json({ status }, status === "queued" ? 202 : 200);
    },
  );

  app.use(async (c, next) => {
    const key = credential(c.req.header("Authorization"), "Bearer");
    const device = key ? store.deviceByKey(key) : undefined;
    if (!device) return c.json({ error: "This device isn't paired with this computer." }, 401);
    c.set("device", device);
    c.set("person", store.person(device.person_id)!);
    await next();
  });

  /** The connection a request names: one Sidebots has by that id, or a server the person asking added. */
  const connectionNamed = (person: Person, id: string) => (Object.hasOwn(CONNECTIONS, id) || store.servers(person.id).some((each) => each.id === id) ? (id as ConnectionId) : undefined);

  /** The agent, if it belongs to the person asking. */
  const ownAgent = (person: Person, id: string) => {
    const agent = store.agent(id);
    return agent && agent.person_id === person.id ? agent : undefined;
  };

  /**
   * The cheapest thing to ask the server: it answers a paired device with
   * nothing. An answer says the server is up and which version of the
   * contract it speaks, and whether it is a refusal says whether the server
   * knows the key that asked.
   */
  app.get("/status", (c) => c.body(null, 204));

  app.get("/diagnostics", (c) => c.json(queue.diagnostics(c.var.person.id)));

  app.post("/diagnostics/stop/:token", (c) => {
    if (!queue.stopActive(c.var.person.id, c.req.param("token"))) return c.json({ error: "That run is no longer active." }, 409);
    return c.json(queue.diagnostics(c.var.person.id));
  });

  app.post("/diagnostics/compact", (c) => {
    const info = queue.diagnostics(c.var.person.id);
    if (!info.canCompact || !info.reclaimable) return c.json({ error: "There’s no space to reclaim safely right now." }, 409);
    try {
      store.compact();
    } catch {
      return c.json({ error: "Couldn’t compact the database. Try again when the Mac is idle." }, 500);
    }
    return c.json(queue.diagnostics(c.var.person.id));
  });

  app.get("/models", async (c) => c.json(await queue.catalogs(c.var.person.id)));

  app.get("/provider-updates", async (c) => c.json(await Promise.all(store.accounts(c.var.person.id).map(({ provider }) => checkUpdate(provider)))));

  app.get("/agents", (c) => c.json(store.agentsFor(c.var.person.id)));

  /** Adds an agent, on one of the providers the person has set up: the one named, or the first they set up. */
  app.post("/agents", async (c) => {
    const { name, avatarId, provider } = await c.req.json<{ name?: string; avatarId?: string; provider?: string }>();
    if (!name?.trim() || !avatarId?.trim()) return c.json({ error: "An agent needs a name and an avatar." }, 400);
    const account = store.accounts(c.var.person.id).find((each) => provider === undefined || each.provider === provider);
    if (!account) return c.json({ error: `${Object.hasOwn(PROVIDERS, provider!) ? PROVIDERS[provider as Provider].name : "That"} isn't set up on your computer.` }, 400);
    const { model } = catalogFor(account.provider, await queue.catalogs(c.var.person.id, account.provider));
    return c.json(store.createAgent(c.var.person, name.trim(), avatarId.trim(), account.provider, undefined, model), 201);
  });

  /**
   * Changes any of an agent's name, avatar and colour, what it answers with,
   * and whether it is muted or hidden. A colour of null takes the avatar's.
   * What it answers with is its provider, which is one the person has set
   * up, one of the provider's models, an effort, and whether it answers in
   * fast mode, and takes effect from the agent's next turn. An agent moved
   * to another provider without a model named starts on the one a new agent
   * starts on there, and keeps its effort when the provider has it.
   */
  app.patch("/agents/:id", async (c) => {
    const { name, avatarId, provider, model, effort, fast, muted, hidden, color, allowed_connections, approval_mode, revoke_approval } = await c.req.json<{
      name?: string;
      avatarId?: string;
      provider?: string;
      model?: string;
      effort?: string;
      fast?: boolean;
      muted?: boolean;
      hidden?: boolean;
      color?: string | null;
      allowed_connections?: ConnectionId[] | null;
      approval_mode?: ApprovalMode;
      revoke_approval?: string;
    }>();
    let agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    if (provider !== undefined && (typeof provider !== "string" || !Object.hasOwn(PROVIDERS, provider) || !store.account(c.var.person.id, provider as Provider))) return c.json({ error: "That isn't set up on your computer." }, 400);
    const target = (provider ?? agent.provider) as Provider;
    const changes: AgentChanges = {};
    if (name !== undefined) {
      if (!name.trim()) return c.json({ error: "An agent needs a name." }, 400);
      changes.name = name.trim();
    }
    if (avatarId !== undefined) {
      if (!store.avatarSheet(avatarId)) return c.json({ error: "No such avatar." }, 400);
      changes.avatar_id = avatarId;
    }
    if (provider !== undefined || model !== undefined) {
      const offered = catalogFor(target, await queue.catalogs(c.var.person.id, target));
      agent = ownAgent(c.var.person, agent.id);
      if (!agent) return c.json({ error: "No such agent." }, 404);
      if (target !== agent.provider) {
        if (provider === undefined) return c.json({ error: "The provider changed. Pick a model again." }, 400);
        changes.provider = target;
        changes.model = offered.model;
        changes.effort = effortMoved(target, agent.effort);
      }
      if (model !== undefined) {
        if (typeof model !== "string" || !Object.hasOwn(offered.models, model)) return c.json({ error: "No such model." }, 400);
        changes.model = model;
      }
    }
    if (effort !== undefined) {
      if (typeof effort !== "string" || !Object.hasOwn(PROVIDERS[target].efforts, effort)) return c.json({ error: "No such effort." }, 400);
      changes.effort = effort as Effort;
    }
    if (typeof fast === "boolean") changes.fast = fast;
    if (typeof muted === "boolean") changes.muted = muted;
    if (typeof hidden === "boolean") changes.hidden = hidden;
    if (color !== undefined) {
      if (color !== null && (typeof color !== "string" || !COLOR.test(color))) return c.json({ error: "A colour is #RRGGBB, or null for the avatar's." }, 400);
      changes.color = color === null ? null : color.toUpperCase();
    }
    if (approval_mode !== undefined) {
      if (typeof approval_mode !== "string" || !Object.hasOwn(APPROVAL_MODES, approval_mode)) return c.json({ error: "Unknown approval mode." }, 400);
      changes.approval_mode = approval_mode;
    }
    if (revoke_approval !== undefined) {
      if (typeof revoke_approval !== "string") return c.json({ error: "Invalid permission." }, 400);
      changes.approvals = (agent.approvals ?? []).filter(({ key }) => key !== revoke_approval);
    }
    if (allowed_connections !== undefined) {
      if (allowed_connections !== null) {
        if (!Array.isArray(allowed_connections) || allowed_connections.some((each) => typeof each !== "string" || !connectionNamed(c.var.person, each))) {
          return c.json({ error: "Allowed connections must be a list of known connections, or null for all." }, 400);
        }
        changes.allowed_connections = [...new Set(allowed_connections)];
      } else {
        changes.allowed_connections = null;
      }
    }
    store.updateAgent(agent, changes);
    return c.json(store.agentWithLatest(agent.id));
  });

  /** Removes an agent with everything it had. A turn it is running is stopped first. */
  app.delete("/agents/:id", async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    await queue.remove(agent);
    store.deleteAgent(agent);
    return c.json({});
  });

  app.get("/agents/:id/about", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    return c.json(store.about(agent));
  });

  /** The skills an agent can follow, and one of them with its steps. */
  app.get("/agents/:id/skills", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    return c.json(store.skills(agent).map(({ body: _, ...skill }) => skill));
  });

  app.get("/agents/:id/skills/:skill", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    const skill = agent && store.skills(agent).find(({ id }) => id === c.req.param("skill"));
    if (!skill) return c.json({ error: "No such skill." }, 404);
    return c.json({ body: skill.body });
  });

  app.put("/agents/:id/instructions", bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const { text, base } = (await c.req.json<{ text?: unknown; base?: unknown }>().catch(() => null)) ?? {};
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    if (typeof text !== "string") return c.json({ error: "Say what the agent should follow." }, 400);
    const kept = text.replaceAll("\r\n", "\n").trim();
    if (kept.length > INSTRUCTIONS_CHARS) return c.json({ error: `Instructions hold up to ${INSTRUCTIONS_CHARS} characters.` }, 400);
    const current = store.instructions(agent);
    if (typeof base === "string" && base.replaceAll("\r\n", "\n").trim() !== current && kept !== current) {
      return c.json({ error: "Instructions changed elsewhere while you were editing. Save again to replace them with yours, or cancel to see the new version.", text: current }, 409);
    }
    if (kept !== current) store.setInstructions(agent, kept);
    return c.json({ text: kept });
  });

  app.put("/shared-memory", bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
    const { text, base } = (await c.req.json<{ text?: unknown; base?: unknown }>().catch(() => null)) ?? {};
    if (typeof text !== "string") return c.json({ error: "Say what your agents should know." }, 400);
    const kept = text.replaceAll("\r\n", "\n").trim();
    if (kept.length > SHARED_MEMORY_CHARS) return c.json({ error: `Shared memory holds up to ${SHARED_MEMORY_CHARS} characters.` }, 400);
    const current = store.sharedMemory(c.var.person.id) ?? "";
    if (typeof base === "string" && base !== current && kept !== current) {
      return c.json({ error: "Shared memory changed elsewhere while you were editing. Save again to replace it with yours, or cancel to see the new version.", text: current }, 409);
    }
    store.setSharedMemory(c.var.person.id, kept);
    return c.json({ text: kept });
  });

  /** What keeps a job from watching the folder a request gives, in words. A schedule that can't be read at all is refused as the job is saved. */
  const folderProblem = async ({ schedule }: Partial<JobFields>) => (schedule?.type === "folder" && !scheduleProblem(schedule, Date.now()) ? queue.checkFolder(schedule.path) : null);

  /** Adds a job to an agent: its title, what it does, its schedule, and whether it runs, which it does unless `enabled` is false. */
  app.post("/agents/:id/jobs", async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    const fields = jobFields(await c.req.json());
    const saved = (await folderProblem(fields)) ?? queue.saveJob(agent.id, fields);
    return typeof saved === "string" ? c.json({ error: saved }, 400) : c.json(saved, 201);
  });

  /** Changes one of an agent's jobs: what the request gives of its title, what it does, its schedule and whether it runs. */
  app.patch("/agents/:id/jobs/:job", async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent || !store.job(agent.id, c.req.param("job"))) return c.json({ error: "No such job." }, 404);
    const fields = jobFields(await c.req.json());
    const saved = (await folderProblem(fields)) ?? queue.saveJob(agent.id, fields, c.req.param("job"));
    return typeof saved === "string" ? c.json({ error: saved }, 400) : c.json(saved);
  });

  /** Makes the key to a job's webhook and answers with it, the one time it is told. The key it had stops working. */
  app.post("/agents/:id/jobs/:job/webhook", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    const made = agent && store.makeWebhookKey(agent.id, c.req.param("job"));
    return made ? c.json(made, 201) : c.json({ error: "No such webhook." }, 404);
  });

  /** Runs one of an agent's jobs now, beside its schedule. */
  app.post("/agents/:id/jobs/:job/run", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent || !store.job(agent.id, c.req.param("job"))) return c.json({ error: "No such job." }, 404);
    const refused = queue.runJobNow(agent.id, c.req.param("job"));
    return refused ? c.json({ error: refused }, 409) : c.json({});
  });

  /** Removes one of an agent's jobs. A run of it that is under way stops. */
  app.delete("/agents/:id/jobs/:job", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent || !store.removeJob(agent.id, c.req.param("job"))) return c.json({ error: "No such job." }, 404);
    queue.stopRun(agent.id, c.req.param("job"));
    return c.json({});
  });

  app.post("/agents/:id/voice", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    const offer = await c.req.json<{ sdp: string; dcid: number }>().catch(() => null);
    if (!offer || typeof offer.sdp !== "string" || !offer.sdp.startsWith("v=0") || !Number.isInteger(offer.dcid) || offer.dcid < 0 || offer.dcid > 65534) {
      return c.json({ error: "The call setup was incomplete. Try again." }, 400);
    }
    const result = await voice.start(c.var.person, c.var.device, agent, offer, c.req.raw.signal);
    return c.json(result, "error" in result ? 409 : 201);
  });

  app.delete("/agents/:id/voice/:call", (c) => {
    if (!voice.end(c.var.device, c.req.param("id"), c.req.param("call"))) return c.json({ error: "No active call on this device." }, 404);
    return c.json({ ok: true });
  });

  app.get("/agents/:id/messages", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    return c.json(store.messages(agent.id, { after: c.req.query("after"), before: c.req.query("before"), through: c.req.query("through") }));
  });

  /**
   * A message arrives as a form, with `body` for the text, `files` for anything
   * sent with it, `replyTo` for the message it answers and `sendId` for retries.
   * A WhatsApp share marks `source` as `whatsapp`. Text alone can come as JSON.
   * A browser writes each line break in a form's text as CRLF, and the text
   * is kept with plain newlines whichever app sent it.
   */
  app.on("POST", ["/agents/:id/messages", "/agents/:id/messages/whatsapp"], bodyLimit({ maxSize: MESSAGE_BYTES }), async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    const json = c.req.header("Content-Type")?.startsWith("application/json");
    const form = json ? await c.req.json<Record<string, unknown>>() : await c.req.parseBody({ all: true });
    const { sendId } = form;
    if (sendId !== undefined && (typeof sendId !== "string" || !/^[\w-]{1,64}$/.test(sendId))) return c.json({ error: "Invalid send ID." }, 400);
    const body = typeof form.body === "string" ? form.body.replaceAll("\r\n", "\n").trim() : "";
    const files = [form.files].flat().filter((file) => file instanceof File);
    if (!body && files.length === 0) return c.json({ error: "A message needs some text or a file." }, 400);
    const uploads = await Promise.all(files.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
    const sent = sendId && store.sentMessage(agent.id, sendId);
    if (sent) return c.json(sent);
    const importing = c.req.path.endsWith("/whatsapp");
    if (importing || form.source === "whatsapp") {
      const archives = uploads.filter(({ name }) => /\.zip$/i.test(name));
      if (archives.length > 1 || (importing && !archives.length)) return c.json({ error: "Share one WhatsApp export at a time." }, 400);
      const archive = archives[0];
      if (archive) {
        const transcript = whatsAppTranscript(archive.bytes);
        if (!transcript) return c.json({ error: "Can't read a single WhatsApp chat from this ZIP. Share the chat .txt file or export without media. ZIPs can contain up to 4,096 entries and 10 MB of chat text." }, 400);
        archive.name = archive.name.slice(0, -4) + ".txt";
        archive.bytes = new TextEncoder().encode(transcript);
      }
    }
    const replyTo = typeof form.replyTo === "string" ? store.message(agent.id, form.replyTo)?.id : undefined;
    const message = store.addMessage(agent.id, "person", body, "queued", { sendId, files: uploads, replyTo });
    void queue.kick(agent.id);
    return c.json(message, 201);
  });

  /**
   * Sends again a message the agent never answered: one whose turn failed, or
   * was stopped before the agent read it. It waits its turn as it was sent,
   * with its files and the message it answers.
   */
  app.post("/agents/:id/messages/:message/resend", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    const message = agent && store.message(agent.id, c.req.param("message"));
    if (!agent || message?.sender !== "person" || message.status !== "failed") return c.json({ error: "No such message to send again." }, 404);
    store.setStatus(message.id, "queued");
    void queue.kick(agent.id);
    return c.json({});
  });

  /**
   * A file in an agent's `attachments/` folder, sent as it is read, a piece at
   * a time, so the server holds only what is on its way to the app however
   * large the file is. Asked with HEAD, it answers only with the file's type
   * and size, so an app can say how big a file is without fetching it.
   */
  app.get("/agents/:id/attachments/:name", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    const path = agent && store.attachment(agent.id, c.req.param("name"));
    if (!path) return c.json({ error: "No such file." }, 404);
    const headers = { "Content-Type": CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", "Content-Length": String(statSync(path).size), "Cache-Control": "private, max-age=31536000, immutable" };
    return c.req.method === "HEAD" ? c.body(null, 200, headers) : c.body(Readable.toWeb(createReadStream(path)) as ReadableStream, 200, headers);
  });

  app.post("/agents/:id/read", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    return c.json(store.markRead(agent.id));
  });

  app.post("/agents/:id/fresh-start", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    return c.json(queue.freshStart(agent.id), 201);
  });

  /** Stops the turn the agent is running. The chat says so once the turn has ended. */
  app.post("/agents/:id/stop", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    queue.stop(agent.id);
    return c.json({});
  });

  const reply = z.union([
    z.strictObject({ allow: z.boolean() }),
    z.strictObject({ remember: z.literal(true) }),
    z.strictObject({ choice: z.string().trim().min(1).max(2000) }),
    z.strictObject({ secret: z.string().max(16384).refine((value) => !!value.trim()) }),
  ]);
  app.post("/agents/:id/asks/:message", bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    const answer = reply.safeParse(await c.req.json().catch(() => null));
    if (!answer.success) return c.json({ error: "Enter one valid answer." }, 400);
    if (!queue.answer(agent.id, c.req.param("message"), "allow" in answer.data ? answer.data.allow : answer.data)) return c.json({ error: "The agent is no longer waiting for an answer to that." }, 409);
    return c.json(store.message(agent.id, c.req.param("message")));
  });

  const said = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

  /** The apps the person's agents can use as them, each with the account it is connected as. */
  app.get("/connections", (c) => {
    void connections.checkDrive(c.var.person.id);
    return c.json(connections.list(c.var.person.id));
  });

  /** Adds a tool server of the person's own by its address, for their agents to use once they have signed in to it, or at once when it needs no sign-in. */
  app.post("/connections", async (c) => {
    const { name, url } = (await c.req.json<{ name?: unknown; url?: unknown }>().catch(() => null)) ?? {};
    if (typeof name !== "string" || typeof url !== "string") return c.json({ error: "A server needs a name and an address." }, 400);
    try {
      return c.json(await connections.addServer(c.var.person.id, { name, url }), 201);
    } catch (failure) {
      return c.json({ error: said(failure) }, 400);
    }
  });

  /** Starts the person's sign-in to a connection, and answers where the phone opens it. */
  app.post("/connections/:id/sign-in", async (c) => {
    const connection = connectionNamed(c.var.person, c.req.param("id"));
    if (!connection) return c.json({ error: "No such connection." }, 404);
    try {
      return c.json(isServer(connection) ? await connections.signInServer(c.var.person.id, connection, c.var.device) : connections.signIn(c.var.person.id, connection, c.var.device), 201);
    } catch (failure) {
      return c.json({ error: said(failure) }, 501);
    }
  });

  app.delete("/connections/:id/sign-in", async (c) => {
    const connection = connectionNamed(c.var.person, c.req.param("id"));
    if (!connection) return c.json({ error: "No such connection." }, 404);
    const { state } = await c.req.json<{ state: string }>();
    connections.cancel(c.var.person.id, connection, c.var.device.id, state);
    return c.json({});
  });

  /**
   * Makes a connection from `url`, the address its sign-in's page ended on in
   * the phone, and answers with it as it now stands. The person's agents that
   * wait for the connection go on.
   */
  app.put("/connections/:id", async (c) => {
    const connection = connectionNamed(c.var.person, c.req.param("id"));
    if (!connection) return c.json({ error: "No such connection." }, 404);
    const { url } = await c.req.json<{ url?: string }>();
    if (typeof url !== "string") return c.json({ error: "A connection is made from the address its sign-in ended on." }, 400);
    try {
      const connected = await connections.finish(c.var.person.id, connection, url, c.var.device.id);
      if (!isServer(connection)) queue.connected(c.var.person.id, connection);
      return c.json(connected);
    } catch (failure) {
      return c.json({ error: said(failure) }, 400);
    }
  });

  /** Enables or disables a local macOS connection. */
  app.put("/connections/:id/local", async (c) => {
    const connection = connectionNamed(c.var.person, c.req.param("id"));
    if (!connection || isServer(connection)) return c.json({ error: "No such connection." }, 404);
    const body = (await c.req.json<{ enabled?: unknown }>().catch(() => null)) ?? {};
    if (typeof body.enabled !== "boolean") return c.json({ error: "Say whether to turn this connection on or off." }, 400);
    try {
      const updated = await connections.setLocal(c.var.person.id, connection, body.enabled);
      if (body.enabled) queue.connected(c.var.person.id, connection);
      return c.json(updated);
    } catch (failure) {
      return c.json({ error: said(failure) }, 400);
    }
  });

  /** Forgets a connection (or one specific account when `?account=` is given). A server the person added goes altogether. */
  app.delete("/connections/:id", (c) => {
    const connection = connectionNamed(c.var.person, c.req.param("id"));
    if (!connection) return c.json({ error: "No such connection." }, 404);
    if (isServer(connection)) {
      connections.removeServer(c.var.person.id, connection);
      return c.json({});
    }
    const rawAccount = c.req.query("account");
    if (rawAccount !== undefined && !rawAccount.trim()) return c.json({ error: "Account cannot be empty." }, 400);
    const account = rawAccount?.trim() || undefined;
    return c.json(connections.remove(c.var.person.id, connection, account));
  });

  app.on(["POST", "DELETE"], "/agents/:id/messages/:message/pin", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    const message = store.pinMessage(agent.id, c.req.param("message"), c.req.method === "POST");
    if (!message) return c.json({ error: "No such message." }, 404);
    return c.json(message);
  });

  app.get("/agents/:id/pinned", (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    return c.json(store.pinnedMessages(agent.id));
  });

  /** Open loops and commitments tracked for the person. */
  app.get("/commitments", (c) => c.json(store.commitments(c.var.person.id)));

  const timestamp = z.number().int().min(-8640000000000000).max(8640000000000000);
  const details = z.object({
    title: z.string().trim().min(1).max(200),
    owner: z.enum(["me", "other"]).optional(),
    counterparty: z.string().trim().max(120).nullish(),
    due_at: timestamp.nullish(),
    notes: z.string().trim().max(500).nullish(),
  });
  const commitment = details.extend({ agent_id: z.string().min(1).nullish(), source_message_id: z.string().min(1).nullish() });
  const changes = details.partial().extend({
    status: z.enum(["open", "done", "snoozed"]).optional(),
    snoozed_until: timestamp.nullish(),
  });
  app.post("/commitments", async (c) => {
    const body = commitment.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Check the title, due date and follow-up details." }, 400);
    const { agent_id, source_message_id } = body.data;
    if (agent_id && !ownAgent(c.var.person, agent_id)) return c.json({ error: "No such agent." }, 404);
    if (source_message_id && (!agent_id || !store.message(agent_id, source_message_id))) return c.json({ error: "No such message." }, 404);
    return c.json(store.addCommitment(c.var.person.id, body.data), 201);
  });

  app.patch("/commitments/:id", async (c) => {
    const body = changes.safeParse(await c.req.json().catch(() => null));
    if (!body.success || !Object.keys(body.data).length) return c.json({ error: "Check the follow-up details." }, 400);
    const patch = body.data;
    if (patch.status === "snoozed" && (!patch.snoozed_until || patch.snoozed_until <= Date.now())) return c.json({ error: "Choose a future time to snooze until." }, 400);
    if (patch.snoozed_until !== undefined && patch.snoozed_until !== null && patch.status !== "snoozed") return c.json({ error: "Choose Snooze to set a reminder time." }, 400);
    const updated = store.updateCommitment(c.var.person.id, c.req.param("id"), patch);
    if (!updated) return c.json({ error: "No such commitment." }, 404);
    return c.json(updated);
  });

  app.delete("/commitments/:id", (c) => {
    if (!store.deleteCommitment(c.var.person.id, c.req.param("id"))) return c.json({ error: "No such commitment." }, 404);
    return c.json({});
  });

  /** Structured long-term facts remembered for the person. */
  app.get("/facts", (c) => c.json(store.facts(c.var.person.id)));

  const fact = z.object({
    category: z.enum(Object.keys(FACT_CATEGORIES) as [FactCategory, ...FactCategory[]]).optional(),
    key: z.string().trim().min(1).max(120),
    value: z.string().trim().min(1).max(500),
  });
  app.post("/facts", async (c) => {
    const body = fact.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Check the fact's category, label and value." }, 400);
    return c.json(store.setFact(c.var.person.id, body.data), 201);
  });

  app.patch("/facts/:id", async (c) => {
    const body = fact.partial().safeParse(await c.req.json().catch(() => null));
    if (!body.success || !Object.keys(body.data).length) return c.json({ error: "Check the fact's category, label and value." }, 400);
    const updated = store.updateFact(c.var.person.id, c.req.param("id"), body.data);
    if (updated === "conflict") return c.json({ error: "That label is already in use in this category." }, 409);
    if (!updated) return c.json({ error: "No such fact." }, 404);
    return c.json(updated);
  });

  app.delete("/facts/:id", (c) => {
    if (!store.deleteFact(c.var.person.id, c.req.param("id"))) return c.json({ error: "No such fact." }, 404);
    return c.json({});
  });

  /** The messages that contain `text`, in any of the person's chats. */
  app.get("/search", (c) => {
    const text = c.req.query("text")?.trim();
    return c.json(text ? store.searchMessages(c.var.person.id, text) : []);
  });

  /** Unified FTS5 search across messages, structured facts, and commitments. */
  app.get("/search/all", async (c) => {
    const text = c.req.query("text")?.trim() ?? "";
    const personId = c.var.person.id;
    const results = store.searchAll(personId, text);
    if (!results.messages.length) results.messages = store.matchingMessages(personId, await relatedWords(text, c.req.raw.signal), true);
    return c.json(results);
  });

  /**
   * Where the person's plan or API credit goes, with the plan's limits as the
   * provider last said. The provider is asked again as this answers, and what
   * it says reaches the person's devices on the event stream.
   */
  app.get("/usage", (c) => {
    queue.askLimits(c.var.person.id);
    return c.json(store.usage(c.var.person.id));
  });

  /** The phone says where Apple delivers its notifications, once it allows them. */
  app.delete("/push-token", (c) => {
    store.pauseNotifications(c.var.device.id);
    return c.json({});
  });

  app.put("/push-token", async (c) => {
    const push = pushToken(await c.req.json<Partial<PushToken>>());
    if (!push) return c.json({ error: NOT_A_PUSH_TOKEN }, 400);
    store.setPushToken(c.var.device.id, push);
    return c.json(push);
  });

  /**
   * The phone says where Apple delivers to the Live Activity it shows for a
   * working agent, so the server can end the activity when the work does. A
   * token the server could never use is refused, and the phone ends the
   * activity itself: when the agent has no work left, and when the server
   * sends nothing to Apple.
   */
  app.put("/agents/:id/activity-token", async (c) => {
    const agent = ownAgent(c.var.person, c.req.param("id"));
    if (!agent) return c.json({ error: "No such agent." }, 404);
    const push = pushToken(await c.req.json<Partial<PushToken>>());
    if (!push) return c.json({ error: NOT_A_PUSH_TOKEN }, 400);
    if (!pushes) return c.json({ error: "This computer sends nothing to Apple, so it can't end a Live Activity." }, 501);
    if (avatarStateOf(store.agentWithLatest(agent.id)!) !== "working") return c.json({ error: "The agent isn't working." }, 409);
    store.setActivityToken(c.var.device.id, agent.id, push);
    return c.json(push);
  });

  /** The device unpairs itself. The computer forgets it, with its keys and where its notifications go, and refuses it from its next request. */
  app.delete("/device", (c) => {
    voice.end(c.var.device);
    store.removeDevice(c.var.device.id);
    return c.json({});
  });

  app.get("/avatars", (c) => c.json(store.avatars()));

  app.get("/avatars/:id/spritesheet", (c) => {
    const path = store.avatarSheet(c.req.param("id"));
    if (!path) return c.json({ error: "No such avatar." }, 404);
    return c.body(readFileSync(path), 200, { "Content-Type": "image/png", "Cache-Control": "max-age=3600" });
  });

  /**
   * What the person's agents do in the browser they share with them, for the
   * desktop app, where the browser is. Each action's answer comes back as a
   * form, with `result` as JSON and any files downloaded.
   */
  app.use("/browser/*", async (c, next) => {
    if (c.var.device.kind !== "desktop" || c.var.device.remote) return c.json({ error: "The shared browser is in the desktop app on the server’s Mac." }, 403);
    await next();
  });
  app.get("/browser/actions", (c) =>
    streamSSE(c, async (stream) => {
      const done = Promise.withResolvers<void>();
      const leave = queue.browser.attach(c.var.person.id, (command) => void stream.writeSSE({ event: "action", data: JSON.stringify(command) }));
      const stop = store.onChange((_, paired) => void (paired.has(c.var.device.id) || done.resolve()));
      stream.onAbort(done.resolve);
      const ping = setInterval(() => (store.isPaired(c.var.device) ? void stream.writeSSE({ event: "ping", data: "" }) : done.resolve()), KEEPALIVE_MS);
      void stream.writeSSE({ event: "ping", data: "" });
      await done.promise;
      clearInterval(ping);
      stop();
      leave();
    }),
  );
  app.post("/browser/actions/:id", bodyLimit({ maxSize: MESSAGE_BYTES }), async (c) => {
    const form = await c.req.parseBody({ all: true });
    let result: BrowserResult;
    try {
      result = JSON.parse(String(form.result));
      if (!result || !["done", "changed", "private", "interrupted", "beyond", "download", "handed", "failed"].includes(result.outcome)) throw new Error();
    } catch {
      return c.json({ error: "Invalid browser response." }, 400);
    }
    const files = await Promise.all([form.files].flat().filter((file) => file instanceof File).map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
    if (!queue.browser.answered(c.var.person.id, c.req.param("id"), result, files)) return c.json({ error: "Nobody waits for that." }, 409);
    return c.json({});
  });

  /**
   * New messages and status changes for the person's agents, each with its
   * agent as the chat list shows it, the agents the person adds, changes
   * and deletes, and what a provider says of how they sign in to it, so every
   * device of theirs keeps up.
   */
  app.get("/events", (c) => {
    const person = c.var.person;
    return streamSSE(c, async (stream) => {
      const done = Promise.withResolvers<void>();
      const send = (name: string, event?: StreamEvent) => {
        void stream.writeSSE({ event: name, data: event ? JSON.stringify(event) : "" });
      };
      const stop = store.onChange((change, paired) => {
        if (!paired.has(c.var.device.id)) return done.resolve();
        if ("shared_memory" in change) {
          if (change.person_id === person.id) send("memory", { shared_memory: change.shared_memory });
          return;
        }
        if ("instructions" in change) {
          if (change.person_id === person.id) send("instructions", { agentId: change.agentId, instructions: change.instructions });
          return;
        }
        if ("job" in change || "removedJob" in change) {
          const { person_id, ...event } = change;
          if (person_id === person.id) send("job", event);
          return;
        }
        if ("connections" in change) {
          if (change.person_id === person.id) send("connections", { connections: connections.list(person.id) });
          return;
        }
        if ("commitments" in change) {
          if (change.person_id === person.id) send("commitments", { commitments: store.commitments(person.id) });
          return;
        }
        if ("facts" in change) {
          if (change.person_id === person.id) send("facts", { facts: store.facts(person.id) });
          return;
        }
        if ("plan" in change) {
          if (change.person_id === person.id) send("plan", { plan: change.plan });
          return;
        }
        if ("agent" in change) {
          if (change.agent.person_id !== person.id) return;
          if (change.deleted) return send("deleted", { deleted: change.agent.id });
          return send("agent", { message: null, agent: change.agent });
        }
        // A message between two agents is in both their chats, and changes how both stand.
        for (const agent of change.agents) {
          if (agent.person_id === person.id) send("message", { message: change.message, agent, pinOnly: change.pinOnly });
        }
      });
      stream.onAbort(done.resolve);
      const ping = setInterval(() => store.isPaired(c.var.device) ? send("ping") : done.resolve(), KEEPALIVE_MS);
      send("ping");
      await done.promise;
      clearInterval(ping);
      stop();
    });
  });

  return app;
}
