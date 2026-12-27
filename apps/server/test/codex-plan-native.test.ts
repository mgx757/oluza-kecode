import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { codexPlanArgs, codexPlanConfig, codexSubagentArgs, verifyCodexSubagentsDisabled, verifyPlanMcp } from "../src/engines/codex-plan.js";
import { codexLaunchSpec, RpcConnection } from "../src/engines/codex-rpc.js";
import { scope } from "../src/log.js";
import { killProcessTree } from "../src/procs.js";

// Exercise the installed binary without an account, a model call, or user config.
// The loopback endpoint captures the actual advertised tools and ends the request.
const spec = codexLaunchSpec();
it.skipIf(!spec || spec.verbatim).each(["plan", "default"] as const)("installed Codex enforces the native %s tool inventory", async (mode) => {
  const planning = mode === "plan";
  const root = mkdtempSync(path.join(os.tmpdir(), "seework-native-plan-"));
  const cwd = path.join(root, "project");
  mkdirSync(cwd);
  const marker = path.join(root, "started");
  let received!: (request: { names: string[]; effort: unknown }) => void;
  const request = new Promise<{ names: string[]; effort: unknown }>((resolve) => { received = resolve; });
  const api = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (req.url?.endsWith("/responses")) {
        const payload = JSON.parse(body);
        if (Array.isArray(payload.tools))
          received({ names: payload.tools.map((t: { name?: string; type: string }) => t.name ?? t.type), effort: payload.reasoning?.effort });
      }
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end('{"error":{"message":"End of offline capability check"}}');
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1`;
  writeFileSync(path.join(root, "config.toml"), [
    'model = "gpt-5.3-codex"', 'model_provider = "loopback"',
    '[features]', 'multi_agent = true', 'multi_agent_v2 = true', '[model_providers.loopback]',
    'name = "loopback"', `base_url = "${url}"`, 'wire_api = "responses"', 'supports_websockets = false',
    ...(planning ? ['[mcp_servers.probe]', `command = ${JSON.stringify(process.execPath)}`,
      `args = ${JSON.stringify(["-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "started")`])}`] : []),
  ].join("\n"));
  const child = spawn(spec!.file, [...spec!.args, ...(planning ? codexPlanArgs : codexSubagentArgs)], {
    cwd, env: { ...process.env, CODEX_HOME: root, OPENAI_API_KEY: "", CODEX_API_KEY: "" },
    stdio: "pipe", windowsHide: true, detached: process.platform !== "win32",
  });
  child.stderr.resume();
  const rpc = new RpcConnection(child, { onNotification() {}, onRequest() {} }, scope("engine:codex"));
  try {
    await rpc.request("initialize", { clientInfo: { name: "seework_test", version: "1" }, capabilities: { experimentalApi: planning } });
    rpc.notify("initialized", {});
    await verifyCodexSubagentsDisabled(rpc, cwd);
    const config = planning ? await codexPlanConfig(rpc, cwd) : undefined;
    const res = await rpc.request<{ thread: { id: string }; model: string; sandbox: unknown }>("thread/start", {
      cwd, config, ephemeral: true, sandbox: "read-only", approvalPolicy: "untrusted",
      approvalsReviewer: "user", ...(planning ? { environments: [] } : {}),
    });
    expect(res.sandbox).toMatchObject({ type: "readOnly", networkAccess: false });
    if (planning) await verifyPlanMcp(rpc, res.thread.id);
    await rpc.request("turn/start", {
      threadId: res.thread.id, input: [{ type: "text", text: "Plan", text_elements: [] }],
      ...(planning ? {
        collaborationMode: { mode: "plan", settings: { model: res.model, reasoning_effort: "high", developer_instructions: null } },
        environments: [], sandboxPolicy: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted",
      } : {}),
    });
    const { names, effort } = await request;
    if (planning) {
      // Allowed plan tools: request_user_input (ask the user) and view_image
      // (read-only image viewing, matching PLAN_TOOLS in src/engines/planning.ts).
      expect(names.sort()).toEqual(["request_user_input", "view_image"]);
      expect(effort).toBe("high");
    } else {
      expect(names.some((name) => /shell|exec_command/.test(name))).toBe(true);
      expect(names.filter((name) => /agent|collab|spawn/.test(name))).toEqual([]);
    }
    expect(existsSync(marker)).toBe(false);
  } finally {
    rpc.close("test complete");
    if (child.pid && child.exitCode === null && child.signalCode === null) await killProcessTree(child.pid);
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
}, 30_000);
