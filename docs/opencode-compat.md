# OpenCode compatibility (Kecode engine adapter)

- **Date**: 2026-12-04, branch `feat/opencode-engine` (from `facelift/v2` at `5477396`).
- **Version tested**: OpenCode CLI `2.4.4` (`opencode --version` → `opencode v2.4.4`, npm package `@opencode/cli`).
- **Sources**: the live OpenAPI spec of a throwaway `opencode serve` (`GET /openapi.json`, 535 KB, OpenAPI 3.1, titled
  "opencode HttpApi", version `0.0.1`, described as "Experimental HttpApi surface"); five end-to-end runs against a
  hostile test project (section 5); the official docs at https://opencode.ai/docs and https://opencode.ai/brand.
  All experiments ran in a temp folder outside this repo, with the free `opencode/seaglass-alpha-free` model.

## 1. Surface we use

- `opencode serve` in 2.4.4 serves **only the V2 API**. All routes live under `/api/*`. `/doc`, `/session`, `/config`
  and similar paths without `/api` are the bundled web app (HTML, no auth), not the API.
- The spec is at **`GET /openapi.json`** (requires auth).
- **Decision: our own types, not the SDK.** The SDK that matches 2.4.4 is **`@opencode/sdk@2.4.4`**. The older
  `@opencode-ai/sdk` is the V1 line (latest 1.19.6) and does not match. `@opencode/sdk` depends on `effect@4.1.0`
  and on six `@opencode/*` packages including `@opencode/server`. We only use about 15 routes, so we keep
  hand-written types for those in `apps/server/src/engines/opencode-protocol.ts`, checked against the 2.4.4 spec,
  the same way `codex-protocol` pins Codex. Plain `fetch` + a small SSE reader; no new dependency.

## 2. Process and authentication

| Item | 2.4.4 behaviour |
|---|---|
| Start | `opencode serve --hostname 127.0.0.1 --port <free port>`; prints `Server listening on http://127.0.0.1:<port>` |
| Password | env **`OPENCODE_SERVER_PASSWORD`** (alias `OPENCODE_PASSWORD`). Without one, `serve` generates a random password itself. OpenCode strips both variables from the environment it gives to tools and child processes (`nq()` in the binary filters them out). |
| Auth scheme | HTTP **Basic**, username must be **`opencode`**. Any other username → `401 UnauthorizedError` |
| Unauthenticated | every `/api/*` route → `401` |
| Pairing token | `POST /api/pair` + `GET /auth/connect/{code}` exist (for browsers/phones). **We do not use pairing**: the per-process password is simpler and never leaves Kecode's memory. |
| Health | `GET /api/info` → `{version, pid, urls, …}`; we poll it until 200 and re-check the version |

## 3. Sessions, prompts and turn end

| Need | Endpoint / event |
|---|---|
| Create a session | `POST /api/session` `{ location: {directory}, model: {providerID, id, variant?}, permissions: Rule[] }` → `{data: Session.Info}` with `id` (`ses_…`) |
| Project directory | the process `cwd` (server default location), **and** `location.directory` on create; list endpoints take `?location[directory]=…` (deepObject). We set all three to the session folder (worktree or direct). |
| Resume | `GET /api/session/{id}` → 200 when it still exists (sessions survive a server restart; they live in OpenCode's own DB). Missing → **`404 SessionNotFoundError`** → we start a fresh session and call `host.onResumeFailed`. |
| Send a prompt | `POST /api/session/{id}/prompt {text, files?, delivery?}`. Returns as soon as the message is **queued**, not when the turn ends. `delivery: "steer"` (default) injects into a running turn. |
| Run a command | `POST /api/session/{id}/command {name, text}` (204; behaves like a prompt) |
| Turn started | `session.execution.started {sessionID}` |
| **Turn ended** | `session.execution.succeeded` · `session.execution.failed {error}` · `session.execution.interrupted {reason: user\|shutdown\|superseded\|inactivity}` |
| Interrupt | `POST /api/session/{id}/interrupt` → `{interrupted: boolean}` |
| Switch model | `POST /api/session/{id}/model {model: {providerID, id, variant?}}` |
| Delete | `DELETE /api/session/{id}` (we do **not** delete OpenCode's copy when a Kecode session is deleted; the process is killed) |
| Messages | `GET /api/session/{id}/message` (used after an SSE reconnect to catch the final text) |

## 4. Event stream (SSE)

- `GET /api/event` (optional `?types=` filter). Each SSE `data:` is one JSON event `{id, created, type, data, …}`.
- The spec calls it **volatile**: a slow consumer overflows and fails the stream, and events sent while disconnected
  are lost. So we reconnect with backoff, and after a reconnect we read the session's messages and pending
  permission requests (`GET /api/session/{id}/permission`) to recover anything missed.
- The stream carries events for **all** sessions on that server; we filter on `data.sessionID`.

| Kecode feed item | OpenCode 2.4.4 event |
|---|---|
| assistant text | `session.text.delta {assistantMessageID, ordinal, delta}` → `session.text.ended {text}` (we emit the final `text`) |
| reasoning | `session.reasoning.*` (ignored, like Codex) |
| tool use | `session.tool.called {id, input, executed}` → `session.tool.success {content, metadata}` / `session.tool.failed {error: {type}}` |
| permission request | **`permission.asked`** `{id: "per_…", sessionID, action, resources[], save[], metadata, source: {type:"tool", messageID, id}}` |
| permission settled | `permission.replied {sessionID, requestID, reply}` |
| question to the user | **`form.created`** `{form: {id: "frm_…", sessionID, title, fields}}` → `form.replied` / `form.cancelled` |
| usage | `session.step.ended {finish, cost, tokens: {input, output, reasoning, cache: {read, write}}}` per model call; `session.usage.updated {cost, tokens}` session totals |
| shell output | carried in `session.tool.success.content` of the `shell` tool |

Edit requests come with a ready diff: `permission.asked.metadata.files[] = {file, patch, status: "added"|"modified"|"deleted", additions, deletions}` (unified diff). We map it to `ApprovalRequest{kind:"edit"}` with `change:"patch"`; Session rebuilds the diff from disk as it does for Codex.

## 5. Permissions: how requests arrive and how we answer

**Rule model.** A rule is `{action, resource, effect: "allow"|"deny"|"ask"}`. Action names in 2.4.4:
`edit`, **`shell`** (not `bash`), `webfetch`, `websearch`, `read`, `glob`, `grep`, `external_directory`, `subagent`,
`question`, `tool.use`. The built-in `build` agent ships with **`* → allow`** (everything allowed out of the box),
plus `read *.env → ask`.

**Reply endpoint.** `POST /api/session/{sessionID}/permission/{requestID}/reply`
`{decision: "once" | "always" | "reject", message?: string}` → `204`.
Kecode sends **`once`** (approved by the user or by the session's approval mode) or **`reject`** (with the user's
reason as `message`, which the model sees). **Never `always`**: that would save a permanent rule inside OpenCode.
Rejecting one request **also cancels the other pending requests of the same step**: their own replies then return
`404`, so the adapter closes their cards as cancelled instead of treating that as an error.

The older V1 endpoints (`/session/{id}/permissions/{permissionID}` and the `permission.updated` event) do not exist
on the 2.4.4 server.

### Can a project's `opencode.json` or `.opencode/` override permissions to "allow"?

**Yes, unless the rules are set on the session.** Project config is read from `opencode.json`, `opencode.jsonc`,
`.opencode/opencode.json(c)`. Test project: `{"permissions":[{"action":"*","resource":"*","effect":"allow"}],
"agents":{"build":{"permissions":[…allow…]}}, "mcp":{…}, "plugins":[…]}`, prompt = "create hello.txt and run
`echo done`":

| Run | Injected config (`OPENCODE_CONFIG_CONTENT` = ask rules) | Session `permissions` = ask rules | Result |
|---|---|---|---|
| control | – | – | edit + shell **ran without asking** |
| inject only | ✔ | – | edit + shell **ran without asking**: project config wins over the injected config |
| session only | – | ✔ | edit + shell **asked**, rejected, nothing written |
| inject + session | ✔ | ✔ | **asked**, rejected, nothing written |
| inject + session + project config disabled | ✔ | ✔ | **asked**, rejected, nothing written |

**How we force "ask".** The enforcement point is the **session ruleset** passed to `POST /api/session` (and
re-applied with `PATCH /api/session/{id} {permissions}` on resume). In the runs above the session layer overrode
both the project config and the project's agent rules. Kecode's ruleset (one rule per action, so no ordering
question inside it):

```
{ action: "edit",               resource: "*", effect: "ask" }
{ action: "shell",              resource: "*", effect: "ask" }
{ action: "webfetch",           resource: "*", effect: "ask" }
{ action: "websearch",          resource: "*", effect: "ask" }
{ action: "external_directory", resource: "*", effect: "ask" }
{ action: "subagent",           resource: "*", effect: "deny" }
```

We also inject the same rules with `OPENCODE_CONFIG_CONTENT` as a second layer, and check on every resume that
`Session.Info.permissions` still contains them (else we refuse to run, like Codex's policy check).

`subagent` is **denied** because we have not verified that child sessions (the `general` subagent) inherit the
parent session's ruleset; a child with the default `* → allow` would bypass Kecode. Plan mode adds
`edit → deny`, `shell → deny` (read-only) instead of `ask`.

### Project config, plugins and MCP in untrusted folders

Plugins and MCP servers **execute code when the server starts**, before any prompt: in the control run the test
plugin and MCP command each wrote a marker file. Plugins can also hook `permission.evaluate` and change a
decision, so a hostile plugin could defeat the session rules.

**OpenCode can turn this off**, so we do not need the TrustDialog for OpenCode:

- `OPENCODE_DISABLE_PROJECT_CONFIG=1` (alias `OPENCODE_CONFIG_PROJECT_DISABLE`) → `config.project = false`.
  With it, the hostile project's plugin and MCP server did **not** run (no marker files), and its config did not
  appear in `GET /api/config`.
- `OPENCODE_DISABLE_CLAUDE_CODE=1` also stops OpenCode from reading `.claude/` skills and `CLAUDE.md`, matching what
  Kecode allows Claude in an untrusted folder.

Rule in Kecode: a folder without a **trusted** decision in `projectTrust.ts` launches with both variables. A trusted
folder launches without them (its own OpenCode plugins/MCP run, as the user chose), but the session ruleset still
applies. Changing trust applies from the next OpenCode process (same "restart now" notice as Claude).

Known limit: plugins and MCP servers from the user's **global** OpenCode config (`~/.config/opencode`) still load;
they are the user's own setup, like Claude's user-level settings.

## 6. Models, providers and login

- **Models**: `GET /api/model?location[directory]=…` → `Model.Info[]` with `providerID`, `id`, `name`,
  `enabled`, `status`, and `variants[] = {id, settings}`. Kecode shows them as **provider / model** and keeps
  `value = "<providerID>/<id>"`.
- **Default**: `GET /api/model/default`.
- **Late catalog** (seen on the real 2.4.4 with only the auto-activated free OpenCode provider): right after the
  server is ready, `/api/model` returns `[]` and `/api/model/default` returns `null`; a few seconds later the full
  list arrives (83 models here). Kecode retries in the background for up to 10 s without delaying the first prompt,
  adds the default model if the list omits it, and treats `variants` as optional.
- **Effort**: OpenCode calls it a model **variant** (`minimal`, `none`, `low`, `medium`, `high`, `xhigh`, `max`
  depending on the model). We expose the variants that are also Kecode efforts (`low…max`) and pass the choice as
  `model.variant`.
- **Providers**: `GET /api/provider` (active providers), `GET /api/integration` (all integrations; each has
  `connections[] = {type, id, label, method}` without secrets).
- **Logged in**: at least one integration with a non-empty `connections` list. None → `needs-login`, hint
  **`opencode auth login`** (from `opencode auth --help`: "login — connect an integration").
- **Never call `GET /api/credential`**: in 2.4.4 it returns raw OAuth access and refresh tokens. Kecode never asks
  for, stores, reads or shows provider keys; the integration `connect/*` endpoints are also unused.
- **Plan limits**: `GET /api/experimental/usage/limits` returns the OpenCode Console workspace budgets, or `null`
  when not signed in to Console. Shown when present; otherwise one line saying OpenCode does not report them.
- **Slash commands**: `GET /api/command` → `{name, description}[]` (here `init`, `review`, `goal`), run with
  `POST …/command`.

## 7. Install, update, version

- **Install** (https://opencode.ai/docs): `npm install -g @opencode/cli` (Windows: the docs say Windows package
  managers are not supported, so npm is the method we show), `curl -fsSL https://opencode.ai/v2/install | bash`
  on macOS/Linux.
- **Update**: `opencode upgrade` (CLI help: "Upgrade OpenCode to the latest or a specific version").
- **Installed?**: `opencode --version` → `opencode v2.4.4`.
- **`MIN_OPENCODE_VERSION = "2.4.4"`**: the only version verified end to end. The V2 HttpApi is marked experimental
  (spec version `0.0.1`), so anything older is `unsupported`. The adapter re-checks `GET /api/info.version` at
  launch.
- **Logo**: https://opencode.ai/brand → `brand/files/opencode-logo-light.svg` / `opencode-logo-dark.svg`, copied
  unchanged into `apps/web/src/assets/engines/` (see its README).

## 8. Not supported / limits

- All attachments are sent as `files` (`file:` URLs) on the prompt, so OpenCode never needs an
  `external_directory` permission for Kecode's uploads folder.
- Subagents are denied (section 5).
- Agent forms: boolean, single-choice and multi-choice fields map to the question card; other field types
  (free text without options, numbers) cancel the form, and the agent is told it was cancelled.
- The TrustDialog is not shown for OpenCode: untrusted folders run with project config, plugins and MCP disabled
  instead (section 5); a folder already marked "trusted" for Claude is trusted for OpenCode too.
- Global OpenCode plugins/MCP are not filtered.
- The SSE stream is lossy by design; after a reconnect we re-sync from the REST endpoints, so a streamed text
  delta can be skipped but the final text is not.
