# 04 — Team chat on Supabase  (model: Opus)

Current: `apps/server/src/team/backend.ts` (`TeamBackend` interface), `team/mock.ts` (MockTeamBackend), `team/service.ts`, `packages/shared/src/team.ts`, web `Team.tsx`, `useTeam.ts`, `teamModel.ts`.
Build `team/supabase.ts` implementing `TeamBackend`; select it when `SUPABASE_URL` and `SUPABASE_ANON_KEY` are set (read from `apps/server/.env`, gitignored), else keep the mock.

Requirements:
- Auth: Supabase OAuth with Google and GitHub, PKCE, opened in the system browser; callback on the local server. Store the refresh token in the OS keychain (`keytar` or OS-native equivalent), never in plain files or the web client.
- The local server is the only Supabase client; the web UI talks to it over the existing WebSocket protocol only.
- Public ID: `OS-XXXX-XXXX` (Crockford base32, no I/L/O/U), unique, generated server-side (DB function).
- Text only. Messages are rendered as plain text; never auto-fed to any agent. Keep the existing secret-detection warning before send.
- SQL migration in `apps/server/supabase/migrations/*.sql`: tables profiles, conversations, members, messages, requests; RLS on every table (members-only read/write; requests visible to sender/recipient; profile lookup returns only public_id, name, avatar); realtime on messages/requests/conversations.
- Never use or commit the service_role key. Only URL + anon key.
- Tests: contract tests that run the same suite against Mock and (skipped unless env present) Supabase.
Commit `feat(team): supabase backend`. Report the SQL to run and the redirect URLs to add in Supabase Auth settings.
