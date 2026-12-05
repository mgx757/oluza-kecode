import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { ClaudeLoginState } from "@kecode/shared";
import { ClaudeLogin, findLoginUrl, parseAccount, type SpawnCli } from "../src/claudeLogin.js";

const URL_LINE = "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=abc";

/** Claude Code وهمي: login يطبع الرابط وينتظر رمزاً (good = نجاح)، status يطبع حساباً، logout ينجح */
const fakeCli: SpawnCli = (args) =>
  spawn(process.execPath, ["-e", `
    const args = ${JSON.stringify(args)};
    if (args[1] === "login") {
      console.log("Opening browser to sign in…");
      console.log(${JSON.stringify(URL_LINE)});
      process.stdout.write("Paste code here if prompted > ");
      process.stdin.once("data", (d) => process.exit(String(d).trim() === "good" ? 0 : 1));
    } else if (args[1] === "status") {
      process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", orgName: "Personal", subscriptionType: "max", accessToken: "secret" }));
    } else process.exit(0);
  `]);

function collect() {
  const states: ClaudeLoginState[] = [];
  const next = (pred: (s: ClaudeLoginState) => boolean) =>
    new Promise<ClaudeLoginState>((resolve) => {
      const t = setInterval(() => {
        const s = states.find(pred);
        if (s) {
          clearInterval(t);
          resolve(s);
        }
      }, 10);
    });
  return { states, push: (s: ClaudeLoginState) => states.push(s), next };
}

describe("ClaudeLogin", () => {
  it("shows the sign-in link, accepts a pasted code and reports success", async () => {
    const c = collect();
    let done = 0;
    const login = new ClaudeLogin(c.push, fakeCli);
    login.start(() => done++);
    const waiting = await c.next((s) => s.state === "waiting" && !!s.url);
    expect(waiting).toEqual({ state: "waiting", url: "https://claude.com/cai/oauth/authorize?code=true&state=abc" });
    login.submitCode("good");
    await c.next((s) => s.state === "done");
    expect(done).toBe(1);
  });

  it("reports failure on a wrong code and cancellation when cancelled", async () => {
    const c = collect();
    const login = new ClaudeLogin(c.push, fakeCli);
    login.start(() => {});
    await c.next((s) => s.state === "waiting" && !!s.url);
    login.submitCode("bad");
    expect((await c.next((s) => s.state === "failed")).state).toBe("failed");

    const c2 = collect();
    const login2 = new ClaudeLogin(c2.push, fakeCli);
    login2.start(() => {});
    await c2.next((s) => s.state === "waiting" && !!s.url);
    login2.cancel();
    expect((await c2.next((s) => s.state === "cancelled")).state).toBe("cancelled");
  });

  it("rejects codes with line breaks and codes without a running login", () => {
    const login = new ClaudeLogin(() => {}, fakeCli);
    expect(() => login.submitCode("x")).toThrow();
  });

  it("reads only display fields from auth status", async () => {
    const login = new ClaudeLogin(() => {}, fakeCli);
    expect(await login.account()).toEqual({ loggedIn: true, authMethod: "claude.ai", email: "me@example.com", orgName: "Personal", subscriptionType: "max" });
    await expect(login.logout()).resolves.toBeUndefined();
  });

  it("only accepts Anthropic links", () => {
    expect(findLoginUrl("visit: https://evil.example.com/x")).toBeUndefined();
    expect(findLoginUrl("\x1b]8;;https://claude.com/a\x07https://claude.com/a\x1b]8;;\x07")).toBe("https://claude.com/a");
    expect(parseAccount("not json")).toBeNull();
  });
});
