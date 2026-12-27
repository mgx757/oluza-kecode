# OpenCode compatibility (SeeWork engine adapter)

## Integration hardening on `feat/opencode-engine`

**Merge assessment.** Keep the branch out of a release that requires identical execution guarantees across the three engines. SeeWork now uses the same manual decision path for every approval request it receives. Claude and Codex still have engine-native execution paths with different approval and isolation guarantees. OpenCode's approval boundary also depends on the behavior of its pinned executable. The tests below establish the Windows integration boundary for the tested paths.

| Area | Current enforcement and evidence |
|---|---|
| Global and project extensions | The adapter creates a fresh configuration directory and sets its own XDG configuration, state, cache, and data paths. It strips inherited OpenCode overrides and refuses to launch when a known managed configuration location exists. OpenCode project and Claude Code discovery are disabled. The injected OpenCode policy denies plugins, MCP, and skills. A real Windows 2.4.4 run supplied separate global and workspace configurations and observed neither extension marker. |
| Provider setup | The adapter does a version-only availability check. SeeWork permits signed-out models and provider environment credentials that OpenCode recognizes. It excludes the Desktop credential database, strips OpenCode-specific environment overrides, and disables integration connections. It exposes no OpenCode Console login because Console can deliver policy and MCP configuration at a higher precedence. Personal CLI or Desktop account connections require a different integration design before SeeWork can support them safely. An OpenCode Go API key saved in SeeWork settings is passed only as `providers.opencode-go.settings.apiKey`; the `opencode#*` account denial stays in place. |
| Workspace trust | Claude's legacy trust stays in its existing store. OpenCode uses a separate record, requires workspace-bound consent, and uses the session's regular `AGENTS.md` as bounded prompt text. The reader skips symbolic links and expands no imports. Revocation affects future instruction injection immediately. Text already sent remains in conversation history. Worktree sessions read their own copy, so a change in the original working directory may be absent. |
| Tool permissions | OpenCode uses an ordered deny-by-default list with explicit in-workspace reads, user questions, and selected bookkeeping operations. Edit, shell, web and external-directory requests use `ask`. Plan mode denies those actions. Startup and resume verify the entire ordered session ruleset, including absence of additional rules. SeeWork sends `once` after a user approves or the selected SeeWork mode approves an eligible workspace edit or recognized local read command. Web and external-directory requests still require a user decision. Legacy saved automatic modes require a fresh selection. |
| Subagents | The pinned OpenCode 2.4.4 source and runtime confirm that linked child sessions inherit stored rules by default. Shared filesystem authority, unmediated launch paths, and independent recovery still block native delegation. See the cross-engine design and release gates below. |
| Ownership and lifecycle | SeeWork starts an exact-version executable directly on loopback with a fresh random Basic credential and verifies the PID reported by the authenticated endpoint. A start or teardown keeps track of its own child and awaits shutdown before relaunch. Recovery cleanup for OpenCode requires a recorded OS creation time and the exact server arguments. Legacy records lacking identity evidence are left alone. Real smoke coverage includes two simultaneous processes, independent ports, a 401 for anonymous access, and continued access to one after terminating the other. |
| Recovery and event streaming | Resume verifies the stored session ID and canonical working directory before changing rules. An old ID absent from SeeWork's separate database opens a fresh engine session and emits the existing resume notice. Initial prompts wait for SSE readiness. The adapter serializes submissions, cancels pending approvals on interruption, reconciles outstanding approvals and forms after reconnect, and reports an unknown terminal outcome as an error. Missed assistant content is not fully reconstructed. |
| Undo and concurrent execution | Approval-gated shell edits still use SeeWork's Git snapshots for undo. A workspace guard serializes undo requests within the SeeWork server and blocks new prompts while restoring. Tests exercise a real file change in a fixture repository and simultaneous approvals in separate engine processes. An in-progress or external writer can still race Git snapshots. Undo does not reverse network effects, process side effects, or writes outside the tracked workspace. |

### Three-engine policy review

- **OpenCode.** Config isolation and session rules enforce the adapter policy. OpenCode does not create an OS sandbox for an approved shell process. A local process running as the same OS user can modify that user's application files or control its own child processes. The contract excludes a compromised executable or host account.
- **Codex.** The adapter explicitly requests and checks the user reviewer with the existing `untrusted` policy. Planning verifies read-only access, network restrictions, and disabled MCP. Normal Codex execution retains its native workspace sandbox and configured native tools. Codex decides which operations need to ask SeeWork, so native workspace activity and extension handling do not have OpenCode-equivalent guarantees. Pending cancellation replies are enqueued before the interrupt RPC can settle them upstream.
- **Claude.** Tool requests received by SeeWork await a manual decision. Workspace settings are filtered and project MCP has its existing explicit, fingerprinted consent. Normal Claude still loads user settings and has native preapproved operations. The code audit did not establish that user or managed settings and tools are fully mediated by SeeWork in normal mode.

### Verification and release limits

- `pnpm test` passed 489 server tests and 308 web tests. The three opt-in live Claude tests were separate. The focused server security run passed 131 tests across OpenCode, Codex, approvals, workspace trust, process ownership, and engine status.
- `pnpm typecheck` and `pnpm build` passed. Vite reported a roughly 693 kB minified JavaScript chunk. The Windows terminal integration printed `AttachConsole failed` diagnostics, with its tests passing.
- The separate live Claude run passed command discovery. Two model-dependent tests failed before reaching their assertions because the configured organization's subscription disables Claude Code model access. Those checks still need a supported Claude account.
- Run the installed-CLI smoke from the repository root with `node apps/server/node_modules/tsx/dist/cli.mjs apps/server/test/opencode-live-smoke.mts`. It uses a temporary SeeWork profile, two owned local CLI children, and inert plugin and MCP fixtures. It opens no model turn and touches no Desktop configuration.
- Windows process and configuration paths were exercised against OpenCode 2.4.4. macOS and Linux launch and cleanup behavior, a live OpenCode model turn under the revised policy, and recovery after a forced GUI crash remain unverified. Detached shell descendants can outlive an engine whose parent exited before tree cleanup. Provider keys passed through the environment remain accessible to commands a user approves.
- The release pin is deliberate because V2's experimental API and its permission ordering are enforcement dependencies. Existing OpenCode transcripts stored by SeeWork remain readable. A transcript ID from the former shared OpenCode database generally needs a fresh engine session.

Primary references [OpenCode policy precedence](https://opencode.ai/docs/policies/#precedence), [managed configuration paths](https://opencode.ai/docs/config/#locations), [provider storage](https://opencode.ai/docs/cli/providers/#storage), [plugin loading and discovery](https://opencode.ai/docs/plugins/).

## Subagent architecture and release gates

**Decision.** Ship the fail-closed approval and identity safeguards independently of a worker runtime. Keep native delegation unavailable in SeeWork until the execution boundary has been verified for that engine and platform. The first production candidate should use SeeWork-managed workers running the selected engine in separate containment. Native delegation can follow where an adapter can meet the same admission, mediation, and termination contract.

### Protocol and execution findings

| Engine | What is available | What prevents complete mediation |
|---|---|---|
| OpenCode 2.4.4 | A child session has its own ID, `parentID`, model, events and pending approvals. The pinned `Session.create` implementation defaults to the parent's location, permissions and metadata. The live API probe confirmed the ordered rules on a child, its event identity and its inherited location. Session interruption and job cancellation address individual IDs. | Inheritance defaults to the same authority and location, with no child-specific OS boundary. A supplied child ruleset replaces the inherited default, so a caller must enforce a restriction itself. The tool's delegation check and child scheduling are separate. The configured command path can evaluate shell templates and start a child outside that check. Native jobs can outlive the parent turn, and shutdown can leave a child eligible for recovery. SSE visibility is downstream of admission and can be lost. [Session creation](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/session.ts), [native spawn](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/tool/plugin/subagent.ts), [command dispatch](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/config/plugin/command.ts), [job cancellation](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/session/subagent-job.ts). |
| Claude Code Agent SDK 0.3.299 | The installed TypeScript bridge exposes `agentID` on tool approval callbacks, subagent identity on hook inputs and messages, and `stopTask(taskId)`. Task events have `task_id`, optional `parent_task_id`, and a run ID for distinguishing resumes. The SDK advertises scoped tool lists and optional worktree isolation. | `canUseTool` receives unresolved requests. Native allow rules, some built-in reads and read-only shell actions, modes, and hooks can resolve actions earlier. `PreToolUse` can add checks for delivered tool events, but hook ordering, timing, coverage and failure behavior need verification. Worktree isolation changes the working tree. It does not establish filesystem, process or network isolation. Project filtering protects the project settings path. User and managed settings, plugins, hooks, MCP startup, forked skills, and workflow dispatch remain relevant for a production worker. Presence of an agent ID on a message is execution evidence. The tool callback requires its own trusted identity. [Subagent events](https://code.claude.com/docs/en/agent-sdk/subagents), [permission ordering](https://code.claude.com/docs/en/agent-sdk/permissions), [SDK hooks](https://code.claude.com/docs/en/agent-sdk/hooks), [settings scopes](https://code.claude.com/docs/en/settings). |
| Codex app-server 0.162.1 | The generated protocol exposes `threadId` and `turnId` on approvals, `parentThreadId` on child threads, and collaboration items with sender and receiver IDs. The pinned source restores live approval policy, reviewer, cwd and permission profile after child role selection and intersects supported environment permission profiles. Native interruption addresses a thread and turn. | The native sandbox and exec policy can allow operations without issuing an app-server approval. Child creation and restart happen within the harness, and thread or item events do not form a pre-execution registration barrier. A parent sandbox inherited by children can still give several writers the same workspace. Client-owned dynamic tools can be brokered. Direct native tools, configuration hooks, app integrations, and MCP calls need separate inventory and containment. Testing one child cannot establish the behavior of both multi-agent feature implementations, cold resume, or every supported process environment. [Pinned child policy](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/core/src/agent/child_config.rs), [spawn and resume](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/core/src/agent/control/spawn.rs), [exec policy](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/core/src/exec_policy.rs). |

The installed Claude SDK's executable JavaScript maps the wire `agent_id` to callback `agentID`, sends `stop_task` with `task_id`, and turns the tool removals into CLI options. The shipped CLI was observed through its real SDK stream and advertised model tool schema. Claude's proprietary native tool dispatcher was not available for source review.

Treat imperative engine endpoints and extension lifecycle code as privileged even when the engine publishes separate approvals for the model's tools. Examples include native shell and terminal endpoints, reconnect and resume operations, scheduled jobs, skill template execution, MCP handshake and callbacks, and plugin activation. A worker should receive neither the SeeWork server token nor a parent engine's control credentials. An approved shell command in a regular parent session retains the host authority given to that command. The managed worker boundary must supply its own narrower authority.

### Safeguards implemented

- The shared session approval path rejects explicit child identity, foreign engine-session identity, and unverified Claude delegation entry points before making a card. It logs denied provenance and invalidates pending approvals when the native root is replaced. Root decisions still use the existing cards. Provenance comes from the adapter's native transport metadata.
- OpenCode retains the session-wide `subagent` deny. Its isolated config removes the native delegation and configured-command plugins and disables automations. Built-in commands remain available in the installed CLI probe. The adapter refuses a linked child as a root before patching or prompting it. A child creation or fork event linked to the active root stops the owned process.
- Claude removes Agent, Task, Workflow, and agent-team entry points from the tool configuration. The adapter checks the initialization inventory and stops on unexpected typed child activity. The installed CLI test verifies that direct delegation tools are absent from the model request, while root tools remain available.
- Codex disables both multi-agent flags at process startup and verifies the effective flags before a working thread starts. It refuses child-thread resume, rejects approvals outside the current root and active turn, and discards foreign thread events. Unexpected native collaboration in its own root stops that adapter. The installed binary is checked in both regular and Plan mode using a loopback model endpoint.
- These checks restrict the known entry points and requests SeeWork can identify. An initialized tool list and a late event-driven stop are detection layers. They cannot undo work performed by an engine, an extension, or a descendant before it was reported. Existing parent-session extension behavior remains outside this change.

### Proposed production worker

1. **Admit before launch.** The server creates a SeeWork job ID, root ID, parent ID, generation and absolute deadline. Attach immutable engine, workspace snapshot, isolation profile, subject, tool manifest and policy revision. Record the admission decision before starting a binary or registering MCP. Only a verified lifecycle endpoint can associate a provider ID with the job. Require authenticated child identity on every request. Treat a missing, conflicting or reused identity as a denial.
2. **Inherit by intersection.** Derive each worker's maximum authority from the live parent policy, then intersect it with the worker profile and the delegated task scope. Omitted grants are denied. An approval authorizes one canonical operation against an already-permitted resource. It cannot widen the ceiling. Parent cancellation or policy revocation cascades through nested jobs and invalidates outstanding approvals, including approvals waiting on diff generation.
3. **Mediate before side effects.** Validate and freeze an operation's exact arguments, paths, worktree, network destination or MCP method. Bind the card to the SeeWork root, child and generation, the transport request ID and the operation fingerprint. On reply, revalidate lifecycle and policy revision, consume the decision once, and send it only to the original blocked execution. Capture execution start, output references and outcome separately. Allocate one sequence per job and record redacted decision and cancellation events so replays can recreate cards without restoring executable grants.
4. **Enforce access outside the engine.** Start each worker with a read-only snapshot plus private scratch storage, a minimal environment and no ambient host, Git, provider, or connector credentials. Run it in an OS-enforced filesystem, process and network boundary. A Git worktree separates revisions. Mounts or ACLs enforce access. Use a verified container/VM backend on supported platforms. A Windows Job Object or Unix process group can help clean up owned processes and needs a separate access boundary. Broker provider traffic and approved operations; require a bounded isolated executor for shell. Stage edits as proposed patches and validate the base revision and paths again before applying them to the parent.
5. **Control concurrency and lifetime.** Enforce per-root depth, active-worker, output and deadline limits. Start with parallel read-only workers. Give each writer its own overlay and serialize accepted patch application with conflict checks. Individual cancellation revokes the worker before sending its native interrupt. Recursive cancellation takes an atomic subtree snapshot and rejects new children before stopping it. Reconcile terminal state from authoritative runtime status, then stop the owned process or container when the grace period expires. Recovery starts with no executable grants and cannot relaunch jobs before identity and policy are re-established.
6. **Treat extensions as code.** Prefer SeeWork-owned broker tools that expose explicit, reviewed operations. Start any external MCP server in its own containment after explicit consent for the exact executable or endpoint, manifest digest, environment schema and egress scope. Bind credentials to the connector and resource. Re-review code or manifest changes. Model protocol permission applies to tool calls, while isolation also covers server startup, callbacks, nested tools and background work. Keep in-engine plugins with arbitrary hooks outside the worker trust boundary until a constrained extension interface exists.

The first implementation milestone is a local worker with isolated read-only inputs, brokered reads, and durable cancellation. Preserve native model selection, reasoning and context management inside that worker. Add independent write overlays, shell tools and connectors as separately tested capabilities. An upstream native implementation is viable when it offers an authenticated admission callback before any child side effect, complete pre-execution dispatch for all privileged actions, and trustworthy job ownership and termination. Until then, the worker path preserves engine capabilities through controlled tools.

### Release criteria

- Exercise each supported engine build on each target OS with controlled model fixtures. Test direct and indirect launches, parent-child ID collisions, malformed and late events, reused operation IDs, foreign approvals, cancellation mid-approval and mid-execution, and restart with unsent work. Require evidence from the runtime that rejected operations caused no side effects.
- Verify filesystem, process and network boundaries with boundary fixtures for links and path aliases, inherited handles and credentials, detached processes, sandbox startup and kill failure, connector startup, and extension reload. Include request races and concurrent writers. Record what remains platform-specific.
- Verify that native privileges cannot exceed the broker's policy under managed settings, restored sessions, background jobs, or engine updates. Review normal-mode MCP and extension paths each time a native adapter is proposed for enablement. Require replayable execution and approval audit records before enabling child approvals.
- Current verification covers root safeguards and metadata. Active per-child cards, lifecycle controls, worker isolation, concurrent writes, brokered extensions, and descendant cleanup are release gates for enabling delegation.

### Windows verification for this pass

- The default suite passed 500 server tests and 308 web tests, with the three opt-in hosted Claude tests gated separately. Workspace typecheck and the server and web production build passed.
- The installed OpenCode 2.4.4 smoke verified inherited child rules and location, SSE lineage, built-in command availability, exclusion of the configured child command, refusal to resume a child as a root, and independent process ownership.
- Installed Claude and Codex checks used local provider fixtures. The Claude CLI advertised ordinary root tools without delegation tools. Codex's actual regular and Plan mode requests omitted native subagent controls even when the fixture configuration requested both multi-agent features.
- The separate hosted Claude run passed command discovery. Both model-dependent tests failed because the organization disables subscription access for Claude Code. Hosted delegated execution and OS containment across platforms remain unverified.

## Original 2.4.4 compatibility observations

The sections below record how the original integration behaved. The hardening section above governs current behavior where the two differ.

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
| Pairing token | `POST /api/pair` + `GET /auth/connect/{code}` exist (for browsers/phones). **We do not use pairing**: the per-process password is simpler and never leaves SeeWork's memory. |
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
| Delete | `DELETE /api/session/{id}` (we do **not** delete OpenCode's copy when a SeeWork session is deleted; the process is killed) |
| Messages | `GET /api/session/{id}/message` (used after an SSE reconnect to catch the final text) |

## 4. Event stream (SSE)

- `GET /api/event` (optional `?types=` filter). Each SSE `data:` is one JSON event `{id, created, type, data, …}`.
- The spec calls it **volatile**: a slow consumer overflows and fails the stream, and events sent while disconnected
  are lost. So we reconnect with backoff, and after a reconnect we read the session's messages and pending
  permission requests (`GET /api/session/{id}/permission`) to recover anything missed.
- The stream carries events for **all** sessions on that server; we filter on `data.sessionID`.

| SeeWork feed item | OpenCode 2.4.4 event |
|---|---|
| assistant text | `session.text.delta {assistantMessageID, ordinal, delta}` → `session.text.ended {text}` (we emit the final `text`) |
| reasoning | `session.reasoning.ended {assistantMessageID, ordinal, text}` → collapsed thinking section (deltas and `started` are ignored) |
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
SeeWork sends **`once`** (approved by the user or by the session's approval mode) or **`reject`** (with the user's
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
both the project config and the project's agent rules. SeeWork's ruleset (one rule per action, so no ordering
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
parent session's ruleset; a child with the default `* → allow` would bypass SeeWork. Plan mode adds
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
  SeeWork allows Claude in an untrusted folder.

Rule in SeeWork: a folder without a **trusted** decision in `projectTrust.ts` launches with both variables. A trusted
folder launches without them (its own OpenCode plugins/MCP run, as the user chose), but the session ruleset still
applies. Changing trust applies from the next OpenCode process (same "restart now" notice as Claude).

Known limit: plugins and MCP servers from the user's **global** OpenCode config (`~/.config/opencode`) still load;
they are the user's own setup, like Claude's user-level settings.

## 6. Models, providers and login

- **Models**: `GET /api/model?location[directory]=…` → `Model.Info[]` with `providerID`, `id`, `name`,
  `enabled`, `status`, and `variants[] = {id, settings}`. SeeWork shows them as **provider / model** and keeps
  `value = "<providerID>/<id>"`.
- **Default**: `GET /api/model/default`.
- **Late catalog** (seen on the real 2.4.4 with only the auto-activated free OpenCode provider): right after the
  server is ready, `/api/model` returns `[]` and `/api/model/default` returns `null`; a few seconds later the full
  list arrives (83 models here). SeeWork retries in the background for up to 10 s without delaying the first prompt,
  adds the default model if the list omits it, and treats `variants` as optional.
- **Effort**: OpenCode calls it a model **variant** (`minimal`, `none`, `low`, `medium`, `high`, `xhigh`, `max`
  depending on the model). We expose the variants that are also SeeWork efforts (`low…max`) and pass the choice as
  `model.variant`.
- **Providers**: `GET /api/provider` (active providers), `GET /api/integration` (all integrations; each has
  `connections[] = {type, id, label, method}` without secrets).
- **Logged in**: at least one integration with a non-empty `connections` list. None → `needs-login`, hint
  **`opencode auth login`** (from `opencode auth --help`: "login — connect an integration").
- **Never call `GET /api/credential`**: in 2.4.4 it returns raw OAuth access and refresh tokens. SeeWork never asks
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
  `external_directory` permission for SeeWork's uploads folder.
- Subagents are denied (section 5).
- Agent forms: boolean, single-choice and multi-choice fields map to the question card; other field types
  (free text without options, numbers) cancel the form, and the agent is told it was cancelled.
- The TrustDialog is not shown for OpenCode: untrusted folders run with project config, plugins and MCP disabled
  instead (section 5); a folder already marked "trusted" for Claude is trusted for OpenCode too.
- Global OpenCode plugins/MCP are not filtered.
- The SSE stream is lossy by design; after a reconnect we re-sync from the REST endpoints, so a streamed text
  delta can be skipped but the final text is not.
