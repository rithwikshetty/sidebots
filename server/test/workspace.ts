import assert from "node:assert/strict";

export function mcpCall(init?: RequestInit): { id: string; params: { name: string; arguments: Record<string, any> } } {
  const call = JSON.parse(String(init?.body));
  assert.equal(call.method, "tools/call");
  assert.equal(call.jsonrpc, "2.0");
  return call;
}

export function mcpReply(id: string, data: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", structuredContent: data } });
}
