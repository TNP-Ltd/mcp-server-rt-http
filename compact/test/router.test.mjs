import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createRouter, RT_ARGUMENT } from "../router.mjs";
import { instancesFromEnv, serverEnv } from "../config.mjs";

const TWO = [{ name: "helpdesk", about: "faults and support" }, { name: "bpms", about: "orders" }];

function harness(instances) {
  const sent = instances.map(() => []);
  const replies = [];
  const router = createRouter({ instances, send: (i, m) => sent[i].push(m), reply: (m) => replies.push(m) });
  return { router, sent, replies };
}

const toolList = { tools: [{ name: "get_ticket", description: "Get a ticket.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }] };

test("tools/list goes to every RT; the first answers, with the rt argument added", () => {
  const { router, sent, replies } = harness(TWO);
  router.fromClient({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(sent[0].length, 1);
  assert.equal(sent[1].length, 1);
  // The second RT answering first is dropped, whatever the order
  router.fromServer(1, { jsonrpc: "2.0", id: 1, result: toolList });
  assert.equal(replies.length, 0);
  router.fromServer(0, { jsonrpc: "2.0", id: 1, result: toolList });
  assert.equal(replies.length, 1);
  const [tool] = replies[0].result.tools;
  assert.deepEqual(tool.inputSchema.required, [RT_ARGUMENT, "id"]);
  assert.deepEqual(tool.inputSchema.properties[RT_ARGUMENT].enum, ["helpdesk", "bpms"]);
  assert.match(tool.inputSchema.properties[RT_ARGUMENT].description, /helpdesk \(faults and support\); bpms \(orders\)/);
  assert.equal(Object.keys(tool.inputSchema.properties)[0], RT_ARGUMENT);
});

test("a late answer from the second RT is not passed on", () => {
  const { router, replies } = harness(TWO);
  router.fromClient({ jsonrpc: "2.0", id: 7, method: "initialize", params: {} });
  router.fromServer(0, { jsonrpc: "2.0", id: 7, result: { serverInfo: { name: "a" } } });
  router.fromServer(1, { jsonrpc: "2.0", id: 7, result: { serverInfo: { name: "b" } } });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].result.serverInfo.name, "a");
});

test("tools/call goes to the named RT, without the rt argument, with defaults added", () => {
  const { router, sent, replies } = harness(TWO);
  router.fromClient({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_ticket", arguments: { rt: "bpms", id: "42" } } });
  assert.equal(sent[0].length, 0);
  assert.deepEqual(sent[1][0].params.arguments, { id: "42", subfields: { Queue: "Name" } });
  router.fromServer(1, { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify({ id: 42, _url: "https://bpms.example/REST/2.0/ticket/42" }) }] } });
  assert.equal(replies.length, 1);
  // Transformed: the REST URL is gone
  assert.deepEqual(JSON.parse(replies[0].result.content[0].text), { id: 42 });
});

test("tools/call with a missing or unknown rt is refused without reaching any RT", () => {
  const { router, sent, replies } = harness(TWO);
  router.fromClient({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_ticket", arguments: { id: "1" } } });
  router.fromClient({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_ticket", arguments: { rt: "other", id: "1" } } });
  assert.equal(sent[0].length + sent[1].length, 0);
  assert.deepEqual(replies.map((r) => [r.id, r.result.isError]), [[3, true], [4, true]]);
  assert.match(replies[0].result.content[0].text, /rt must be one of: helpdesk, bpms/);
});

test("notifications go to every RT, and come back from any", () => {
  const { router, sent, replies } = harness(TWO);
  router.fromClient({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(sent[0].length + sent[1].length, 2);
  router.fromServer(1, { jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } });
  assert.equal(replies.length, 1);
});

test("one RT: no rt argument, calls passed through", () => {
  const { router, sent, replies } = harness([{ name: "rt" }]);
  router.fromClient({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  router.fromServer(0, { jsonrpc: "2.0", id: 1, result: toolList });
  assert.deepEqual(replies[0].result.tools[0].inputSchema.required, ["id"]);
  router.fromClient({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_queues", arguments: { rt: "kept" } } });
  assert.deepEqual(sent[0][1].params.arguments, { rt: "kept" });
});

test("config: instances from the environment, each server seeing only its own RT", () => {
  const env = { PATH: "/bin", RT_INSTANCES: "helpdesk, bpms", RT_URL_HELPDESK: "https://h", RT_TOKEN_HELPDESK: "ht", RT_URL_BPMS: "https://b", RT_TOKEN_BPMS: "bt", RT_ABOUT_BPMS: "orders" };
  const instances = instancesFromEnv(env);
  assert.deepEqual(instances.map((i) => [i.name, i.about]), [["helpdesk", undefined], ["bpms", "orders"]]);
  assert.deepEqual(serverEnv(env, instances[1]), { PATH: "/bin", RT_URL: "https://b", RT_TOKEN: "bt" });
  assert.throws(() => instancesFromEnv({ RT_INSTANCES: "a" }), /RT_URL_A is not set/);
  assert.throws(() => instancesFromEnv({ RT_INSTANCES: "a", RT_URL_A: "u" }), /no token for a/);
  assert.throws(() => instancesFromEnv({ RT_INSTANCES: "a,a" }), /repeat/);
  assert.deepEqual(instancesFromEnv({ RT_URL: "u" }), [{ name: "rt", env: {} }]);
});

test("end to end: two fake servers behind rt-compact", async () => {
  const index = fileURLToPath(new URL("../index.mjs", import.meta.url));
  const proc = spawn(process.execPath, [index], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      PATH: process.env.PATH,
      RT_COMPACT_SERVER: fileURLToPath(new URL("fake/mcp-server-rt", import.meta.url)),
      RT_INSTANCES: "helpdesk,bpms",
      RT_URL_HELPDESK: "https://helpdesk.example", RT_TOKEN_HELPDESK: "h-token",
      RT_URL_BPMS: "https://bpms.example", RT_TOKEN_BPMS: "b-token",
    },
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const ask = async (msg) => { proc.stdin.write(`${JSON.stringify(msg)}\n`); return JSON.parse((await lines.next()).value); };

  const init = await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.name, "https://helpdesk.example");
  const list = await ask({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t) => t.name), ["whoami"]);
  assert.deepEqual(list.result.tools[0].inputSchema.required, ["rt", "query"]);
  const call = await ask({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "whoami", arguments: { rt: "bpms", query: "x" } } });
  assert.deepEqual(JSON.parse(call.result.content[0].text), { url: "https://bpms.example", token: "b-token", others: [], arguments: { query: "x" } });
  // Each answered once: nothing else is waiting
  const ping = await ask({ jsonrpc: "2.0", id: 4, method: "ping" });
  assert.equal(ping.id, 4);
  proc.stdin.end();
  await new Promise((resolve) => proc.on("exit", resolve));
});
