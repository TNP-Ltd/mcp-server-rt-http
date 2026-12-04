#!/usr/bin/env node
// rt-compact: runs mcp-server-rt and shrinks its read-tool results (see transform.mjs) on the way
// out. MCP over stdio is one JSON-RPC message per line in each direction. Requests are passed to
// mcp-server-rt as they are, apart from defaults added to some tool arguments; responses to
// tools/call and tools/list are transformed; everything else is passed back unchanged.
// It can serve several RTs behind one set of tools, one mcp-server-rt each (config.mjs, router.mjs).
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { instancesFromEnv, serverEnv } from "./config.mjs";
import { createRouter } from "./router.mjs";

const die = (message) => { console.error(`rt-compact: ${message}`); process.exit(1); };

let instances;
try { instances = instancesFromEnv(process.env); } catch (err) { die(err.message); }

const servers = instances.map((instance) => {
  const server = spawn(process.env.RT_COMPACT_SERVER ?? "mcp-server-rt", process.argv.slice(2), {
    stdio: ["pipe", "pipe", "inherit"],
    env: serverEnv(process.env, instance),
  });
  server.on("error", (err) => die(`cannot start mcp-server-rt for ${instance.name}: ${err.message}`));
  // One server gone is all of them: exit, and let the container restart.
  server.on("exit", (code, signal) => {
    for (const s of servers) if (s !== server) s.kill();
    process.exit(code ?? (signal ? 1 : 0));
  });
  return server;
});
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => servers.forEach((s) => s.kill(sig)));

const write = (stream, msg) => stream.write(`${JSON.stringify(msg)}\n`);
const router = createRouter({
  instances,
  send: (i, msg) => write(servers[i].stdin, msg),
  reply: (msg) => write(process.stdout, msg),
});

// A line that isn't JSON is passed on as it is: to the first server, or to the client.
const onLine = (handle, passOn) => (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return passOn(line); }
  handle(msg);
};

createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on("line", onLine(router.fromClient, (line) => servers[0].stdin.write(`${line}\n`)))
  .on("close", () => servers.forEach((s) => s.stdin.end()));

servers.forEach((server, i) => {
  createInterface({ input: server.stdout, crlfDelay: Infinity })
    .on("line", onLine((msg) => router.fromServer(i, msg), (line) => process.stdout.write(`${line}\n`)));
});
