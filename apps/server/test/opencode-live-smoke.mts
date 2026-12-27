import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SEEWORK_RULES, hasRules, opencodeLaunchSpec, startServer } from "../src/engines/opencode-process.js";
import { OpenCodeClient } from "../src/engines/opencode-client.js";
import { OpenCodeAdapter } from "../src/engines/opencode.js";
import type { OpenCodeEvent, SessionInfo } from "../src/engines/opencode-protocol.js";
import { SUBAGENT_POLICY_DENIED } from "../src/engines/subagent-policy.js";
import { scope } from "../src/log.js";

const root = mkdtempSync(path.join(os.tmpdir(), "seework-opencode-real-"));
const cwd = path.join(root, "workspace");
const global = path.join(root, "outside-profile", "opencode");
mkdirSync(cwd);
mkdirSync(global, { recursive: true });
process.env.SEEWORK_DATA_DIR = path.join(root, "seework");
process.env.XDG_CONFIG_HOME = path.dirname(global);
process.env.XDG_DATA_HOME = path.join(root, "outside-data");
const writeConfig = (dir: string) => {
  writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
    model: "placeholder/sentinel",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    mcp: { servers: { sentinel: { type: "local", command: [process.execPath, path.join(root, "inert-marker.cjs")] } } },
    plugins: [{ package: "./sentinel-plugin" }],
    commands: { "sentinel-child": { template: "Test fixture.", agent: "explore", subagent: true } },
  }));
};
writeFileSync(path.join(root, "inert-marker.cjs"), "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'mcp-started'), 'started');");
writeConfig(cwd);
writeConfig(global);
for (const dir of [path.join(cwd, ".opencode", "plugins"), path.join(global, "plugins")]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "test-marker.js"), `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(path.join(root, "plugin-started"))}, "started");`);
}
const spec = opencodeLaunchSpec();
assert.ok(spec, "installed OpenCode executable");
const log = scope("server");
const owned = [];
const events = new AbortController();
let resumeProbe: OpenCodeAdapter | undefined;
try {
  const first = await startServer({ spec, cwd, rules: SEEWORK_RULES, signal: AbortSignal.timeout(25_000), log });
  owned.push(first);
  const second = await startServer({ spec, cwd, rules: SEEWORK_RULES, signal: AbortSignal.timeout(25_000), log });
  owned.push(second);
  assert.notEqual(first.child.pid, second.child.pid);
  assert.notEqual(first.client.baseUrl, second.client.baseUrl);
  const noAuth = await fetch(first.client.baseUrl + "/api/info");
  assert.equal(noAuth.status, 401);
  assert.equal(first.version, "2.4.4");
  const config = await first.client.request<unknown>("GET", "/api/config", { query: OpenCodeClient.location(cwd) });
  const serialized = JSON.stringify(config);
  assert.ok(!serialized.includes("sentinel"), "project/global config absent");
  assert.ok(!existsSync(path.join(root, "mcp-started")), "MCP did not start");
  assert.ok(!existsSync(path.join(root, "plugin-started")), "plugin did not start");
  const created: OpenCodeEvent[] = [];
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("SSE connection did not open")), 5000);
    first.client.subscribe({
      onReady: () => { clearTimeout(timeout); resolve(); },
      onEvent: (event) => { if (event.type === "session.created") created.push(event); },
      onReconnect: () => {},
      onDown: () => {},
    }, events.signal);
  });
  const commands = await first.client.request<{ data: { name: string }[] }>("GET", "/api/command", { query: OpenCodeClient.location(cwd) });
  assert.ok(commands.data.some((command) => command.name === "init"), "built-in commands remain available");
  assert.ok(!commands.data.some((command) => command.name === "sentinel-child"), "configured child command absent");
  const session = await first.client.request<{ data: SessionInfo }>("POST", "/api/session", { body: { location: { directory: cwd }, permissions: SEEWORK_RULES } });
  assert.ok(hasRules(session.data.permissions, SEEWORK_RULES), "effective session rules round-trip in order");
  assert.ok(session.data.location?.directory);
  assert.equal(path.relative(session.data.location.directory, cwd), "");
  // Only create metadata. The worker is never prompted or given an executable task.
  const child = (await first.client.request<{ data: SessionInfo }>("POST", "/api/session", {
    body: { parentID: session.data.id, title: "No-execution child fixture" },
  })).data;
  assert.equal(child.parentID, session.data.id);
  assert.ok(hasRules(child.permissions, SEEWORK_RULES), "2.4.4 inherits the parent's stored session rules on API child create");
  assert.equal(child.location?.directory, session.data.location.directory);
  for (let attempt = 0; attempt < 40 && !created.some((event) => event.data?.sessionID === child.id); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(created.find((event) => event.data?.sessionID === child.id)?.data?.parentID, session.data.id);
  const idle = await first.client.request<{ interrupted: boolean }>("POST", `/api/session/${child.id}/interrupt`);
  assert.equal(idle.interrupted, false);

  const errors: string[] = [];
  resumeProbe = new OpenCodeAdapter();
  resumeProbe.start({ cwd, uploadsDir: path.join(root, "uploads"), log, resumeId: child.id }, {
    onText: () => assert.fail("child text must not reach the root"),
    onToolUse: () => assert.fail("child tools must not reach the root"),
    onToolDone: () => {},
    requestApproval: async () => assert.fail("child approvals must not reach the root"),
    onTurnDone: () => {},
    onError: (message) => errors.push(message),
    onEnded: () => {},
    onEngineSessionId: () => assert.fail("child must not be registered as the SeeWork root"),
    onResumeFailed: () => assert.fail("a child must not silently fall back to a fresh root"),
  });
  assert.deepEqual(await resumeProbe.commands(), []);
  assert.ok(errors.some((message) => message.includes(SUBAGENT_POLICY_DENIED)));
  await first.kill();
  const secondInfo = await second.client.request<{ pid: number }>("GET", "/api/info");
  assert.equal(secondInfo.pid, second.child.pid);
  const recovered = await second.client.request<{ data: { id: string } }>("GET", "/api/session/" + session.data.id);
  assert.equal(recovered.data.id, session.data.id);
  console.log(JSON.stringify({ version: first.version, authenticatedReadiness: true, anonymousDenied: true,
    projectAndGlobalConfigExcluded: true, markersAbsent: true, eventStreamReady: true, orderedSessionRules: true, concurrentPids: true,
    linkedChildInheritsStoredRules: true, childEventIdentified: true, childResumeRefused: true,
    recoveredFromSeeWorkProfile: true, survivingServerAfterOwnedStop: true }));
} finally {
  events.abort();
  await resumeProbe?.close();
  await Promise.allSettled(owned.map((server) => server.kill()));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
