// Routes MCP messages between one client and one or more mcp-server-rt processes, one per RT.
// With several, the client sees one set of tools, each with an extra required argument naming the
// RT (RT_ARGUMENT), instead of a copy of every tool per RT: a call goes to that RT's server, with the
// argument removed. Everything else (initialize, tools/list, ping, notifications) goes to every
// server, and only the first server's answer is passed back. With one server, nothing is added.
import { applyArgumentDefaults, transformResult, transformToolList } from "./transform.mjs";

export const RT_ARGUMENT = "rt";

const key = (id) => JSON.stringify(id);
const isRequest = (msg) => msg?.method !== undefined && msg.id !== undefined && msg.id !== null;
const isNotification = (msg) => msg?.method !== undefined && (msg.id === undefined || msg.id === null);
const isResponse = (msg) => msg?.method === undefined && msg?.id !== undefined && msg.id !== null;

// instances: [{ name, about }], one per server, in the order of the servers; about says what that
// RT holds, for the argument's description. send(index, msg) writes to a server; reply(msg) to the client.
// Request ids are the client's: servers only see ids the client sent, so they cannot clash.
export function createRouter({ instances, send, reply }) {
  const multi = instances.length > 1;
  const names = instances.map((i) => i.name);
  // Client request id -> { tool, waiting: server indexes yet to answer }
  const pending = new Map();
  // Server-initiated request id -> the server that sent it, for the client's answer
  const fromServerRequests = new Map();

  const rtArgument = {
    type: "string",
    enum: names,
    description: `Which RT: ${instances.map((i) => (i.about ? `${i.name} (${i.about})` : i.name)).join("; ")}.`,
  };

  function addRtArgument(result) {
    if (!multi || !Array.isArray(result?.tools)) return result;
    return {
      ...result,
      tools: result.tools.map((t) => {
        const schema = t.inputSchema ?? { type: "object" };
        return {
          ...t,
          inputSchema: {
            ...schema,
            properties: { [RT_ARGUMENT]: rtArgument, ...(schema.properties ?? {}) },
            required: [RT_ARGUMENT, ...(schema.required ?? []).filter((r) => r !== RT_ARGUMENT)],
          },
        };
      }),
    };
  }

  function toAll(msg) {
    instances.forEach((_, i) => send(i, msg));
  }

  function callError(id, text) {
    reply({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
  }

  function fromClient(msg) {
    if (Array.isArray(msg)) return msg.forEach(fromClient);
    if (isNotification(msg)) return toAll(msg);
    if (isResponse(msg)) {
      // An answer to a request a server made
      const target = fromServerRequests.get(key(msg.id)) ?? 0;
      fromServerRequests.delete(key(msg.id));
      return send(target, msg);
    }
    if (!isRequest(msg)) return send(0, msg);

    if (msg.method === "tools/call" && typeof msg.params?.name === "string") {
      const tool = msg.params.name;
      let args = msg.params.arguments ?? {};
      let target = 0;
      if (multi) {
        const { [RT_ARGUMENT]: rt, ...rest } = args;
        target = names.indexOf(rt);
        if (target < 0) return callError(msg.id, `${RT_ARGUMENT} must be one of: ${names.join(", ")}`);
        args = rest;
      }
      pending.set(key(msg.id), { tool, waiting: new Set([target]), answerFrom: target });
      return send(target, { ...msg, params: { ...msg.params, arguments: applyArgumentDefaults(tool, args) } });
    }

    const tool = msg.method === "tools/list" ? "tools/list" : undefined;
    pending.set(key(msg.id), { tool, waiting: new Set(names.keys()), answerFrom: 0 });
    toAll(msg);
  }

  function transform(tool, result) {
    if (!result || tool === undefined) return result;
    try {
      return tool === "tools/list" ? addRtArgument(transformToolList(result)) : transformResult(tool, result);
    } catch (err) {
      // Never lose a result to a bug here: pass it on untransformed.
      console.error(`rt-compact: could not transform ${tool} result: ${err.stack ?? err}`);
      return result;
    }
  }

  function fromServer(index, msg) {
    if (Array.isArray(msg)) return msg.forEach((m) => fromServer(index, m));
    if (isRequest(msg)) fromServerRequests.set(key(msg.id), index);
    if (!isResponse(msg)) return reply(msg);  // notifications and server requests
    const p = pending.get(key(msg.id));
    if (p === undefined) return reply(msg);
    p.waiting.delete(index);
    if (p.waiting.size === 0) pending.delete(key(msg.id));
    if (index !== p.answerFrom) return;
    reply(msg.result ? { ...msg, result: transform(p.tool, msg.result) } : msg);
  }

  return { fromClient, fromServer };
}
