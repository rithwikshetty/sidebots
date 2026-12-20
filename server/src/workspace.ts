import { z } from "zod";
import { CONNECTIONS, type Question } from "./contract.ts";

export class Told extends Error {
  status?: number;
  reasons: string[];
  constructor(message: string, status?: number, reasons: string[] = []) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

export type Call = <Said>(name: string, args?: Record<string, unknown>) => Promise<Said>;
export type Choose = (question: Question) => Promise<string | undefined>;

const VERSION = "2026-07-28";
const approval = z.object({
  requestState: z.string().min(1),
  inputRequests: z.strictObject({
    approval_choice: z.object({
      method: z.literal("elicitation/create"),
      params: z.object({
        mode: z.literal("form"),
        message: z.string(),
        requestedSchema: z.object({
          properties: z.object({
            approval_choice: z.object({
              title: z.string().min(1),
              enum: z.array(z.enum(["ALLOW_ONCE", "DENY_ONCE", "ALLOW_TOOL_ALWAYS", "ALLOW_RESOURCE_ALWAYS", "ALLOW_AUDIENCE_ALWAYS", "ALLOW_OWNER_ALWAYS"])).min(2),
              enumNames: z.array(z.string().trim().min(1).max(2000)),
            }),
          }),
        }),
      }),
    }),
  }),
});

type Failure = { code?: number; message?: string; status?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] };
type Result = {
  resultType?: string;
  isError?: boolean;
  structuredContent?: unknown;
  content?: { type: string; text?: string }[];
  _meta?: { "google.com/error"?: Failure };
};
type Reply = { jsonrpc?: string; id?: string; result?: Result; error?: Failure };

async function responseOf(response: Response, id: string, limit: number): Promise<Reply> {
  const events = response.headers.get("content-type")?.includes("text/event-stream");
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Told("Google returned too much data. Ask for a smaller result.");
    const part = decoder.decode(chunk, { stream: true });
    text += part;
    if (!events || !part.includes("\n")) continue;
    const blocks = text.split(/\r?\n\r?\n/);
    text = blocks.pop()!;
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (!data) continue;
      const reply: Reply = JSON.parse(data);
      if (reply.id === id) return reply;
    }
  }
  if (!events && text) {
    try {
      return JSON.parse(text + decoder.decode());
    } catch {
      throw new Told("Google returned an unreadable response.", response.status);
    }
  }
  return {};
}

export function workspace(
  service: "gmail" | "calendar" | "drive",
  account: string,
  send: (url: string, headers: Record<string, string>, body: string) => Promise<Response>,
  choose?: Choose,
  unattended = false,
): Call {
  const app = CONNECTIONS[service].name;
  const url = `https://${service}mcp.googleapis.com/mcp/v1${unattended ? "self" : ""}`;
  return async <Said>(name: string, args: Record<string, unknown> = {}) => {
    const params = {
      name,
      arguments: args,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "Sidebots", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": choose ? { elicitation: { form: {} } } : {},
      },
    };
    const post = async (answer?: object) => {
      const id = crypto.randomUUID();
      const response = await send(url, {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
        "Accept-Language": Intl.DateTimeFormat().resolvedOptions().locale,
      }, JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { ...params, ...answer } }));
      const reply = await responseOf(response, id, (name === "download_file_content" ? 70 : 10) * 1024 * 1024);
      const result = reply.result;
      const error = reply.error ?? result?._meta?.["google.com/error"];
      const text = result?.content?.find((part) => part.type === "text")?.text;
      if (!response.ok || error || result?.isError) {
        const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].flatMap((item) => item.reason ? [item.reason] : []);
        const message = error?.message ?? text ?? response.statusText;
        if (response.status === 403 && /API has not been used in project .* or it is disabled/.test(message)) {
          throw new Told(`${app} is disabled in the Google Cloud project. The project owner needs to enable the ${app} API and its MCP API. Signing in again won't help.`, 403);
        }
        const status = !response.ok ? response.status : error?.code ?? (/NOT_FOUND/.test(message) ? 404 : /INVALID_ARGUMENT/.test(message) ? 400 : undefined);
        throw new Told(`${app} refused that: ${message}`, status, reasons);
      }
      if (reply.jsonrpc !== "2.0" || reply.id !== id || !result) throw new Told(`${app} returned an unexpected response.`);
      return { result, text };
    };

    let { result, text } = await post();
    if (result.resultType === "input_required") {
      if (!choose) throw new Told(`${app} needs your approval in chat to do that.`);
      const form = approval.safeParse(result);
      if (!form.success) throw new Told(`${app} requested an unsupported confirmation.`);
      const { requestState, inputRequests } = form.data;
      const { message, requestedSchema } = inputRequests.approval_choice.params;
      const { title, enum: values, enumNames: options } = requestedSchema.properties.approval_choice;
      if (values.length !== options.length || new Set(options).size !== options.length || !values.includes("DENY_ONCE")) throw new Told(`${app} returned invalid approval choices.`);
      const label = await choose({ kind: "choice", fixedOptions: true, title: app, what: title, facts: [["Account", account], ["Tool", name]], why: message, detail: "", options });
      if (!label || !options.includes(label)) throw new Told("The request was cancelled. Do not repeat it.");
      const choice = values[options.indexOf(label)];
      ({ result, text } = await post({ requestState, inputResponses: { approval_choice: { action: "accept", content: { approval_choice: choice } } } }));
      if (choice === "DENY_ONCE") throw new Told("The person declined. Do not repeat this action.");
    }
    if (result.resultType && result.resultType !== "complete") throw new Told(`${app} didn't complete the request.`);
    let data = result.structuredContent;
    if (data == null && text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Told(`${app} returned an unreadable result. Check the outcome before trying again.`);
      }
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Told(`${app} returned an unexpected result.`);
    return data as Said;
  };
}
