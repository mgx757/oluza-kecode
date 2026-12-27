import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { EngineLoginState } from "@seework/shared";
import { claudeAccount, claudeLogout, EngineLogin, findLoginUrl, parseAccount, type SpawnCli } from "../src/engineLogin.js";

const CODEX_LINE = "Starting local login server on http://localhost:1455. If your browser did not open, navigate to this URL to authenticate: https://auth.openai.com/oauth/authorize?client_id=x";
const URL_LINE = "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=abc";

/** Claude Code وهمي: login يطبع الرابط وينتظر رمزاً (good = نجاح)، status يطبع حساباً، logout ينجح */
const fakeCli: SpawnCli = (engine, args) =>
  spawn(process.execPath, ["-e", `
    const args = ${JSON.stringify(args)};
    if (args.includes("login")) {
      console.log("Opening browser to sign in…");
      console.log(${JSON.stringify(engine === "codex" ? CODEX_LINE : URL_LINE)});
      process.stdout.write("Paste code here if prompted > ");
      process.stdin.once("data", (d) => process.exit(String(d).trim() === "good" ? 0 : 1));
    } else if (args[1] === "status") {
      process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", orgName: "Personal", subscriptionType: "max", accessToken: "secret" }));
    } else process.exit(0);
  `]);

function collect() {
  const states: EngineLoginState[] = [];
  const next = (pred: (s: EngineLoginState) => boolean) =>
    new Promise<EngineLoginState>((resolve) => {
      const t = setInterval(() => {
        const s = states.find(pred);
        if (s) {
          clearInterval(t);
          resolve(s);
        }
      }, 10);
    });
  return { states, push: (s: EngineLoginState) => states.push(s), next };
}

describe("EngineLogin", () => {
  it("Codex: shows the OpenAI link (not the localhost one) and reports success", async () => {
    const c = collect();
    const login = new EngineLogin("codex", c.push, fakeCli);
    login.start(() => {});
    expect(await c.next((s) => s.state === "waiting" && !!s.url)).toEqual({ state: "waiting", url: "https://auth.openai.com/oauth/authorize?client_id=x" });
    login.submitCode("good");
    await c.next((s) => s.state === "done");
  });

  it("shows the sign-in link, accepts a pasted code and reports success", async () => {
    const c = collect();
    let done = 0;
    const login = new EngineLogin("claude-code", c.push, fakeCli);
    login.start(() => done++);
    const waiting = await c.next((s) => s.state === "waiting" && !!s.url);
    expect(waiting).toEqual({ state: "waiting", url: "https://claude.com/cai/oauth/authorize?code=true&state=abc" });
    login.submitCode("good");
    await c.next((s) => s.state === "done");
    expect(done).toBe(1);
  });

  it("reports failure on a wrong code and cancellation when cancelled", async () => {
    const c = collect();
    const login = new EngineLogin("claude-code", c.push, fakeCli);
    login.start(() => {});
    await c.next((s) => s.state === "waiting" && !!s.url);
    login.submitCode("bad");
    expect((await c.next((s) => s.state === "failed")).state).toBe("failed");

    const c2 = collect();
    const login2 = new EngineLogin("claude-code", c2.push, fakeCli);
    login2.start(() => {});
    await c2.next((s) => s.state === "waiting" && !!s.url);
    login2.cancel();
    expect((await c2.next((s) => s.state === "cancelled")).state).toBe("cancelled");
  });

  it("rejects codes with line breaks and codes without a running login", () => {
    const login = new EngineLogin("claude-code", () => {}, fakeCli);
    expect(() => login.submitCode("x")).toThrow();
  });

  it("reads only display fields from auth status", async () => {
    expect(await claudeAccount(fakeCli)).toEqual({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", orgName: "Personal", subscriptionType: "max" });
    await expect(claudeLogout(fakeCli)).resolves.toBeUndefined();
  });

  it("only accepts Anthropic links", () => {
    expect(findLoginUrl("visit: https://evil.example.com/x")).toBeUndefined();
    expect(findLoginUrl("visit: https://claude.com/a", "codex")).toBeUndefined();
    expect(findLoginUrl("\x1b]8;;https://claude.com/a\x07https://claude.com/a\x1b]8;;\x07")).toBe("https://claude.com/a");
    expect(parseAccount("not json")).toBeNull();
  });
});
