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

export class DriveProblem extends Told {}

export type Call = <Said>(name: string, args?: Record<string, unknown>, beforeResume?: () => Promise<void>) => Promise<Said>;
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

type Failure = { code?: number; message?: string; status?: string; errors?: { reason?: string }[]; details?: { reason?: string; metadata?: { consumer?: string } }[] };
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

type Service = "gmail" | "calendar" | "drive" | "sheets";
const appName = (service: Service) => service === "sheets" ? "Google Sheets" : CONNECTIONS[service].name;

export function refusal(service: Service, response: Response, error?: Failure, text?: string) {
  const app = appName(service);
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].flatMap((item) => item.reason ? [item.reason] : []);
  const message = error?.message ?? text ?? response.statusText;
  const status = !response.ok ? response.status : error?.code ?? (/NOT_FOUND/.test(message) ? 404 : /INVALID_ARGUMENT/.test(message) ? 400 : undefined);
  if ((service === "drive" || service === "sheets") && status === 401) {
    return new DriveProblem("Google Drive rejected the sign-in. Retry or reconnect this account in Settings → Connections.", 401);
  }
  if (status === 403 && (reasons.some((r) => r === "accessNotConfigured" || r === "SERVICE_DISABLED") || /API.*(?:has not been used|disabled)/i.test(message))) {
    const project = error?.details?.find((d) => d.metadata?.consumer)?.metadata?.consumer?.match(/^projects\/(\d+)$/)?.[1] ?? message.match(/project (\d+)/i)?.[1];
    const owner = `Ask the owner of the Sidebots Google Cloud project${project ? ` ${project}` : ""}`;
    if (service === "drive") return new DriveProblem(`Google Drive is disabled. ${owner} to enable drive.googleapis.com and drivemcp.googleapis.com, then retry.`, 403, reasons);
    return new Told(`${app} is disabled in the Google Cloud project. The project owner needs to enable the ${app} API and its MCP API. Signing in again won't help.`, 403, reasons);
  }
  return new Told(`${app} refused that: ${message}`, status, reasons);
}

export function workspace(
  service: Service,
  account: string,
  send: (url: string, headers: Record<string, string>, body: string) => Promise<Response>,
  choose?: Choose,
  unattended = false,
): Call {
  const app = appName(service);
  const url = `https://${service}mcp.googleapis.com/mcp/v1${unattended ? "self" : ""}`;
  return async <Said>(name: string, args: Record<string, unknown> = {}, beforeResume?: () => Promise<void>) => {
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
      if (response.status === 401 && (service === "drive" || service === "sheets")) {
        await response.body?.cancel().catch(() => undefined);
        throw refusal(service, response);
      }
      const reply = await responseOf(response, id, (name === "download_file_content" ? 70 : 10) * 1024 * 1024);
      const result = reply.result;
      const error = reply.error ?? result?._meta?.["google.com/error"];
      const text = result?.content?.find((part) => part.type === "text")?.text;
      if (!response.ok || error || result?.isError) throw refusal(service, response, error, text);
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
      if (choice !== "DENY_ONCE") await beforeResume?.();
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
