// A computer inside the app, for Apple's review. The reviewer has no computer
// of ours to pair with, so their phone pairs with this one: it answers the
// calls the app makes to a paired computer, with made-up agents whose replies
// are written here. Nothing it is sent leaves the phone, and it starts over
// when the app does. A phone reaches it only through a pairing link whose
// host is `DEMO_HOST`, which the review notes give. Nothing in the app leads
// to it.

import { Image } from "react-native";
import {
  CONNECTIONS,
  CONTRACT_HEADER,
  CONTRACT_VERSION,
  KEEPALIVE_MS,
  nextRun,
  scheduleProblem,
  type About,
  type Agent,
  type AgentWithLatest,
  type Avatar,
  type Found,
  type Job,
  type JobFields,
  type Message,
  type Paired,
  type Schedule,
  type Sender,
  type Status,
  type StreamEvent,
  type Usage,
} from "@server/contract";

/** The host of the demo computer in a pairing link. Names under `.invalid` are kept for no computer to have, so none on any network answers to it. */
export const DEMO_HOST = "demo.invalid";
const ORIGIN = `https://${DEMO_HOST}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// How long an agent takes to read a message, and then to reply.
const READS_MS = 700;
const REPLIES_MS = 2800;

// The starter avatars, which a computer serves from its own folder.
const SHEETS: Record<string, number> = {
  cog: require("../../../avatars/cog/spritesheet.png"),
  ember: require("../../../avatars/ember/spritesheet.png"),
  hop: require("../../../avatars/hop/spritesheet.png"),
  mochi: require("../../../avatars/mochi/spritesheet.png"),
  morel: require("../../../avatars/morel/spritesheet.png"),
  moss: require("../../../avatars/moss/spritesheet.png"),
  skye: require("../../../avatars/skye/spritesheet.png"),
  wisp: require("../../../avatars/wisp/spritesheet.png"),
};
const AVATARS: Avatar[] = (
  [
    ["cog", "Cog", "A boxy gold robot with a red antenna light.", "#9B6D0A"],
    ["ember", "Ember", "A warm orange drop with rosy cheeks.", "#D14200"],
    ["hop", "Hop", "A lime frog with eyes on top and a wide grin.", "#59812B"],
    ["mochi", "Mochi", "A round pink slime with a little yellow bow.", "#E31775"],
    ["morel", "Morel", "A small mushroom with a spotted red cap.", "#946D1E"],
    ["moss", "Moss", "A green cat with pointed ears and pink cheeks.", "#26855E"],
    ["skye", "Skye", "A chubby blue bird with an orange beak and a tuft on top.", "#286BF5"],
    ["wisp", "Wisp", "A friendly purple ghost with a wavy hem.", "#845CE5"],
  ] as const
).map(([id, displayName, description, color]) => ({ id, displayName, description, spritesheetPath: "spritesheet.png", color }));

/** Where an avatar's spritesheet is on the phone, in the app's own files. */
export function demoSheet(avatarId: string): string {
  return Image.resolveAssetSource(SHEETS[avatarId] ?? SHEETS.moss)?.uri ?? "";
}

// The files the agents here sent with their replies, by their paths in the agent's folder as a computer writes them: a code of its own, then the file's name with a dash for each space. A computer serves them from that folder.
const SENT: Record<string, number> = {
  "attachments/demo-Flats-in-Brunswick.html": require("../../assets/demo/flats-in-brunswick.html"),
  "attachments/demo-This-week.html": require("../../assets/demo/this-week.html"),
};

/** Where a file sent with a message is on the phone, in the app's own files. */
export function demoFile(path: string): string {
  return Image.resolveAssetSource(SENT[path])?.uri ?? "";
}

/** An agent as it is made up: its page, and its chat so far as who said what and how long ago, with the files it sent. */
type Cast = {
  name: string;
  avatar: string;
  instructions: string;
  memories?: About["memories"];
  jobs?: [title: string, what: string, schedule: Schedule, runs: number][];
  chat: [sender: Sender, body: string, ago: number, ...attachments: string[]][];
};
const CAST: Cast[] = [
  {
    name: "Maya",
    avatar: "moss",
    instructions: "You find things for Alex: flats, flights, a table for Friday. Compare what is on offer, and text Alex only the ones worth a look.",
    memories: [{ name: "The flat Alex wants", description: "What Alex and Sam need in a flat", body: "Brunswick or close to it. Under $650 a week. Two bedrooms. A garden is a bonus." }],
    chat: [
      ["person", "Find me a flat in Brunswick under $650 a week. A garden would be nice.", 55 * MINUTE],
      ["agent", "Found three. The one on Albert St has a garden and a second bedroom for $620. Want me to book an inspection for Saturday?", 12 * MINUTE, "attachments/demo-Flats-in-Brunswick.html"],
    ],
  },
  {
    name: "Theo",
    avatar: "skye",
    instructions: "You help Alex and Sam plan their wedding. Keep track of the vendors, what each has quoted and what still waits on an answer.",
    chat: [
      ["person", "Has the photographer come back yet?", 2 * HOUR],
      ["agent", "The photographer sent her quote. $3,400 for the day, travel included.", 105 * MINUTE],
    ],
  },
  {
    name: "Ruby",
    avatar: "cog",
    instructions: "You brief Alex every morning at 8, in two or three short sentences: the weather, what is on today, and anything urgent.",
    jobs: [
      ["Morning brief", "Weather, today's calendar, and anything urgent in the wedding inbox.", { type: "daily", time: "08:00" }, 9],
      ["Fare watch", "Check the Sydney to Melbourne fare for 4 December. Stay silent unless it is under $900.", { type: "every", minutes: 60 }, 31],
    ],
    chat: [["agent", "17° and clear. Cake tasting at 11, and the celebrant wants a call back.", 4 * HOUR]],
  },
  {
    name: "Leo",
    avatar: "mochi",
    instructions: "You keep Alex and Sam's weekly budget. Say where the week stands in one line, and name the biggest category.",
    chat: [
      ["person", "How did we do this week?", 26 * HOUR + MINUTE],
      ["agent", "$1,140 this week, $90 under. Groceries were the big one.", 26 * HOUR, "attachments/demo-This-week.html"],
    ],
  },
];
// What every agent here replies, in turn. None of them does any work.
const REPLIES = [
  "This is the demo computer, so I can't do real work. On your own computer I'd do what you asked, and text you back when it was done.",
  "Still the demo. Your message reached me as it would reach an agent on your Mac, and this reply came back the same way.",
];
// What the agents used on each of the last seven days, the oldest first, in US dollars.
const DAYS = [1.5, 1.8, 1.7, 1.3, 3.5, 2.4, 1.8];
const TOKENS_A_DOLLAR = 600_000;

let agents: Agent[] = [];
let chats: Record<string, Message[]> = {};
let abouts: Record<string, About> = {};
// The phone's event stream, while it listens.
const hearing = new Set<(event: StreamEvent) => void>();
let made = 0;
// How many messages the person has sent.
let taken = 0;

/** A job as it is made, which has never run. */
function job(agentId: string, id: string, fields: JobFields, createdAt: number, now: number): Job {
  return { id, agent_id: agentId, ...fields, next_at: nextRun(fields.schedule, now), created_at: createdAt, last_run_at: null, last_run_status: "never", last_run_error: null, run_count: 0 };
}

function message(agentId: string, sender: Sender, body: string, at: number, status: Status = "done"): Message {
  return {
    id: `demo-${++made}`,
    agent_id: agentId,
    sender,
    body,
    attachments: [],
    status,
    seen_at: sender === "person" && status === "done" ? at : null,
    reply_to: null,
    job_id: null,
    interim: false,
    ask: null,
    question: null,
    peer_id: null,
    switched: null,
    order: made,
    created_at: at,
  };
}

function addAgent(name: string, avatarId: string, at: number): Agent {
  const agent: Agent = {
    id: `demo-agent-${++made}`,
    person_id: "demo",
    name,
    avatar_id: avatarId,
    provider: "claude",
    model: "opus",
    effort: "medium",
    fast: false,
    ran_on: null,
    muted: false,
    hidden: false,
    color: null,
    allowed_connections: null,
    session_id: null,
    read_at: at,
    chat_changes: 0,
    created_at: at,
  };
  agents.push(agent);
  chats[agent.id] = [];
  abouts[agent.id] = { instructions: `# ${name}\n\nYou are ${name}, one of Alex's agents.`, memories: [], jobs: [], work: [] };
  return agent;
}

/** Sets the computer up as new: the cast, with their chats ending a while ago. */
function start(): void {
  const now = Date.now();
  agents = [];
  chats = {};
  abouts = {};
  made = 0;
  taken = 0;
  for (const { name, avatar, instructions, memories = [], jobs = [], chat } of CAST) {
    const agent = addAgent(name, avatar, now);
    chats[agent.id] = chat.map(([sender, body, ago, ...attachments]) => ({ ...message(agent.id, sender, body, now - ago), attachments }));
    abouts[agent.id] = {
      instructions: `# ${name}\n\n${instructions}`,
      memories,
      jobs: jobs.map(([title, what, schedule, runs], index) => ({
        ...job(agent.id, `job-${index}`, { title, what, schedule, enabled: true }, now - 9 * DAY, now),
        last_run_at: now - 4 * HOUR,
        last_run_status: "succeeded",
        run_count: runs,
      })),
      work: [],
    };
    const brief = abouts[agent.id].jobs.find((job) => job.title === "Morning brief");
    if (brief) chats[agent.id][0].job_id = brief.id;
  }
}
start();

function shown(agent: Agent): AgentWithLatest {
  const chat = chats[agent.id];
  const scheduled = abouts[agent.id].jobs.filter((each) => each.enabled && each.next_at !== null);
  return {
    ...agent,
    latest: chat.at(-1) ?? null,
    working: chat.some((each) => each.status === "queued" || each.status === "running"),
    work: [],
    unread: chat.filter((each) => each.sender === "agent" && each.created_at > agent.read_at).length,
    waiting_on: null,
    result: chat.findLast((each) => each.sender === "agent" && each.status === "done") ?? null,
    has_jobs: abouts[agent.id].jobs.length > 0,
    next_job: scheduled.sort((a, b) => (a.next_at ?? 0) - (b.next_at ?? 0))[0] ?? null,
  };
}

/** Says on the event stream how an agent now stands, with the message that was added or changed in its chat, which counts as a change to the chat. */
function tell(agent: Agent, said: Message | null): void {
  if (said) agent.chat_changes++;
  hearing.forEach((hear) => hear({ message: said, agent: shown(agent) }));
}

/** Takes a message from the person, which its agent reads and then replies to. `replyTo` is the message it answers, when it answers one. */
function take(agent: Agent, body: string, replyTo: string | null): Message {
  const sent = { ...message(agent.id, "person", body, Date.now(), "queued"), reply_to: replyTo };
  const reply = REPLIES[taken++ % REPLIES.length];
  chats[agent.id].push(sent);
  tell(agent, sent);
  // An agent deleted meanwhile, or one of a computer since set up as new, says nothing.
  const still = () => agents.includes(agent);
  setTimeout(() => {
    if (!still()) return;
    Object.assign(sent, { status: "running", seen_at: Date.now() });
    tell(agent, sent);
  }, READS_MS);
  setTimeout(() => {
    if (!still()) return;
    sent.status = "done";
    tell(agent, sent);
    const replied = message(agent.id, "agent", reply, Date.now());
    chats[agent.id].push(replied);
    tell(agent, replied);
  }, REPLIES_MS);
  return sent;
}

function usage(): Usage {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, "0");
  const days = DAYS.map((cost, index) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (DAYS.length - 1 - index));
    return { day: `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`, cost, tokens: cost * TOKENS_A_DOLLAR };
  });
  const total = DAYS.reduce((sum, cost) => sum + cost, 0);
  // The cast share what the days used, the first of them most.
  const shares = [0.45, 0.28, 0.15, 0.12];
  const used = agents.slice(0, shares.length).map((agent, index) => {
    const cost = Math.round(total * shares[index] * 100) / 100;
    return { agent_id: agent.id, kind: abouts[agent.id].jobs.length ? ("job" as const) : ("reply" as const), turns: 7, cost, tokens: cost * TOKENS_A_DOLLAR };
  });
  const limits = [
    { name: "5-hour limit", used: 0.32, resets_at: now.getTime() + 3 * HOUR, at: now.getTime() },
    { name: "Weekly limit", used: 0.41, resets_at: now.getTime() + 4 * DAY, at: now.getTime() },
  ];
  return { used, days, accounts: [{ provider: "claude", apiKey: false, limits }] };
}

function found(text: string): Found[] {
  const wanted = text.toLowerCase();
  return agents
    .flatMap((agent) => chats[agent.id].map((each) => ({ id: each.id, agent_id: agent.id, agent: agent.name, sender: each.sender, body: each.body, created_at: each.created_at })))
    .filter((each) => each.body.toLowerCase().includes(wanted))
    .sort((a, b) => b.created_at - a.created_at);
}

const answer = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { [CONTRACT_HEADER]: String(CONTRACT_VERSION) } });
const refuse = () => answer({ error: "The demo computer doesn't do that." }, 400);

/** The event stream: what the computer says as it happens, until the phone stops listening. */
function events(signal: AbortSignal | undefined): Response {
  const said: string[] = [];
  let wake = () => {};
  const hear = (event: StreamEvent) => {
    said.push(`data: ${JSON.stringify(event)}\n\n`);
    wake();
  };
  hearing.add(hear);
  const ping = setInterval(() => {
    said.push("event: ping\ndata: \n\n");
    wake();
  }, KEEPALIVE_MS);
  signal?.addEventListener("abort", () => {
    clearInterval(ping);
    hearing.delete(hear);
    wake();
  });
  const encoder = new TextEncoder();
  const read = async () => {
    while (said.length === 0) {
      if (signal?.aborted) throw new Error("The phone stopped listening.");
      await new Promise<void>((resolve) => (wake = resolve));
    }
    return { done: false, value: encoder.encode(said.shift()) };
  };
  // The parts of a streamed answer that the app reads.
  const stream = { status: 200, ok: true, headers: new Headers({ [CONTRACT_HEADER]: String(CONTRACT_VERSION) }), body: { getReader: () => ({ read }), cancel: async () => void hearing.delete(hear) } };
  return stream as unknown as Response;
}

/** Whether an address is the demo computer's. */
export function isDemo(url: string): boolean {
  return url.startsWith(`${ORIGIN}/`);
}

/** Answers a call to the demo computer, as a computer the phone has paired with answers it. */
export async function demoFetch(url: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<Response> {
  const { pathname, searchParams } = new URL(url);
  const [, agentId, rest = ""] = /^\/agents\/([^/]+)(\/.*)?$/.exec(pathname) ?? [];
  const agent = agents.find((each) => each.id === agentId);
  if (agentId && !agent) return answer({ error: "That agent is gone." }, 404);
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, never>) : init.body;
  switch (`${init.method ?? "GET"} ${agent ? `/agents/:id${rest.replace(/^\/jobs\/[^/]+/, "/jobs/:job")}` : pathname}`) {
    case "POST /pair": {
      start();
      // The phone keeps a notification key for every computer. This one sends no notifications.
      const paired: Paired = { key: "demo", notificationKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", machine: "Demo computer" };
      return answer(paired, 201);
    }
    case "GET /events":
      return events(init.signal);
    case "GET /agents": {
      // The agent that spoke last comes first, as a computer lists them.
      const last = (agent: AgentWithLatest) => agent.latest?.created_at ?? agent.created_at;
      return answer(agents.map(shown).sort((a, b) => last(b) - last(a)));
    }
    case "GET /avatars":
      return answer(AVATARS);
    case "GET /models":
      return answer({});
    case "GET /provider-updates":
      return answer([]);
    case "GET /diagnostics":
      return answer({ at: Date.now(), uptime: 3600, memory: 64 * 1024 ** 2, database: 1024 ** 2, reclaimable: 0, available: 32 * 1024 ** 3, canCompact: false, active: [], failures: [] });
    case "GET /usage":
      return answer(usage());
    case "GET /connections":
      return answer(Object.entries(CONNECTIONS).map(([connection, about]) => ({ connection, ...about, account: null, accounts: [], available: true })));
    case "GET /search":
      return answer(found(searchParams.get("text") ?? ""));
    case "GET /search/all":
      return answer({ messages: found(searchParams.get("text") ?? ""), facts: [], commitments: [] });
    case "GET /commitments":
      return answer([]);
    case "GET /facts":
      return answer([]);
    case "PUT /push-token":
    case "DELETE /device":
      return answer({});
    case "POST /agents": {
      const { name, avatarId } = body as { name: string; avatarId: string };
      const added = addAgent(name, avatarId, Date.now());
      tell(added, null);
      return answer(added, 201);
    }
    case "GET /agents/:id/messages":
      // A chat here is shorter than a page, so nothing comes before it.
      return answer(searchParams.has("before") ? [] : chats[agent!.id]);
    case "POST /agents/:id/messages": {
      const form = body as FormData;
      const said = (field: string) => form.getAll(field)[0] as string | undefined;
      if (form.getAll("files").length) return answer({ error: "The demo computer takes no photos or files. Send the words by themselves." }, 400);
      return answer(take(agent!, said("body") ?? "", said("replyTo") ?? null), 201);
    }
    case "POST /agents/:id/read":
      agent!.read_at = Date.now();
      return answer(shown(agent!));
    case "PUT /shared-memory": {
      const text = (body as { text: string }).text.trim();
      for (const about of Object.values(abouts)) about.shared_memory = text;
      return answer({ text });
    }
    case "PUT /agents/:id/instructions": {
      const text = (body as { text: string }).text.trim();
      abouts[agent!.id].instructions = text;
      return answer({ text });
    }
    case "GET /agents/:id/about":
      return answer(abouts[agent!.id]);
    case "PATCH /agents/:id": {
      const { avatarId, ...changes } = body as Partial<Agent> & { avatarId?: string };
      Object.assign(agent!, changes, avatarId ? { avatar_id: avatarId } : {});
      return answer(shown(agent!));
    }
    case "DELETE /agents/:id":
      agents = agents.filter((each) => each !== agent);
      hearing.forEach((hear) => hear({ deleted: agent!.id }));
      return answer({});
    case "POST /agents/:id/jobs":
    case "PATCH /agents/:id/jobs/:job": {
      const jobs = abouts[agent!.id].jobs;
      const before = jobs.find((each) => rest.startsWith(`/jobs/${each.id}`));
      const fields = { ...before, ...(body as Partial<JobFields>) } as JobFields;
      const wrong = !fields.title?.trim() ? "Give the job a name." : !fields.what?.trim() ? "Say what the agent does on each run." : before && fields.schedule === before.schedule ? null : scheduleProblem(fields.schedule, Date.now());
      if (wrong) return answer({ error: wrong }, 400);
      const saved = before ? { ...before, ...fields, next_at: fields.schedule === before.schedule ? before.next_at : nextRun(fields.schedule, Date.now()) } : job(agent!.id, `job-${++made}`, { ...fields, enabled: fields.enabled ?? true }, Date.now(), Date.now());
      abouts[agent!.id].jobs = before ? jobs.map((each) => (each === before ? saved : each)) : [...jobs, saved];
      hearing.forEach((hear) => hear({ job: saved }));
      tell(agent!, null);
      return answer(saved, before ? 200 : 201);
    }
    case "POST /agents/:id/jobs/:job/run": {
      // A job here does no work, so its run is over as it starts.
      abouts[agent!.id].jobs = abouts[agent!.id].jobs.map((each) => (rest === `/jobs/${each.id}/run` ? { ...each, last_run_at: Date.now(), last_run_status: "succeeded", last_run_error: null, run_count: each.run_count + 1 } : each));
      const ran = abouts[agent!.id].jobs.find((each) => rest === `/jobs/${each.id}/run`);
      if (ran) hearing.forEach((hear) => hear({ job: ran }));
      tell(agent!, null);
      return answer({});
    }
    case "DELETE /agents/:id/jobs/:job":
      abouts[agent!.id].jobs = abouts[agent!.id].jobs.filter((job) => `/jobs/${job.id}` !== rest);
      tell(agent!, null);
      return answer({});
    default:
      return refuse();
  }
}
