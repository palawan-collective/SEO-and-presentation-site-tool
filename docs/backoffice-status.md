# Backoffice checkpoint — implementation in progress

This branch extends deployed TourForge commit `07c91bca22d8cee9a4383dfa54c17e44f32c3a9e`. The backoffice changes have not been deployed, pushed or merged yet. Production remains on that earlier verified release.

## Implemented on this branch

- Separate business, internal-tool and API scoring profiles; internal scores omit irrelevant business marketing checks, remain provisional, and API profiles receive no website grade.
- IndexedDB recovery with 20 local versions per browser workspace; complete project/screenshot state and active step are retained without AI credentials.
- PostgreSQL-backed versioned project archives with optimistic revision checks and credential stripping.
- `/backoffice` React interface and `/backoffice/api` routes.
- Password-based human sessions, expiring/revocable agent keys, viewer/agent/human roles, same-origin checks for cookie-authenticated writes, and an encrypted provider credential vault.
- Project/provider mappings, approved commit baseline, drift reporting, file-scope task ownership, release evidence, human approval and publishing gates.
- Durable verification/reconciliation jobs, desktop/mobile visual comparison, exact-source rechecks before merging, and code-only recovery PR creation without database restoration.
- Preview mode blocks storing production provider credentials and preview/publish/recovery operations against production.
- Backoffice storage schema version guard prevents older source from silently modifying a newer data schema.

## Tests run successfully

- TypeScript check.
- Existing 59 regression tests.
- Three backoffice tests, including real PostgreSQL/HTTP tests for sessions, agent role restrictions, conflicting tasks, stale snapshots, exact-evidence approval, changed-head rejection, simulated provider publish/reconcile/recovery, key revocation, encryption and audit profiles.
- Production build.
- Existing API endpoint integration test.
- Existing real Chromium fixture test.
- Dependency audit: zero vulnerabilities.

Provider writes in backoffice integration tests use mocks. They did not publish a real website. Full backoffice UI recovery and real-provider preview/release testing remain outstanding.

## Provisioned infrastructure

A dedicated `tourforge-backoffice-db` PostgreSQL 16 container was created on the existing VPS, with persistent volume `tourforge-backoffice-db`, no published database port, and separate database owners for:

- `tourforge_workstation` — production backoffice records (not yet connected to production TourForge).
- `tourforge_workstation_preview` — isolated preview records.
- `tourforge_workstation_test` — fixtures used by integration tests.

Database connection permissions were separated. No customer database was connected or modified. Credentials were generated and retained outside source/chat; no real human backoffice account has been bootstrapped in production yet.

## Remaining before release

1. Test the actual backoffice and project-recovery UI in a private preview, including refresh restoration, old-version selection, blank drafts, cloud save/reopen, login and expired sessions.
2. Bootstrap the real human administrator securely; the earlier password request timed out. Do not reuse test fixture credentials. A generated administrator credential may be retained securely under the user's existing management-access authorization.
3. Configure the dedicated production and preview database environment variables and vault keys in Coolify; do not leak production credentials into PR previews.
4. Seed and independently verify the real TourForge registry and permitted provider access. GitHub and Coolify management access exist locally; they have not yet been loaded into the new vault.
5. Verify the provider adapter endpoints against real accounts, especially Coolify's preview metadata API. Requesting an existing Coolify preview is implemented, but automatic creation depends on the preview configuration and PR webhook. It is not verified yet.
6. Vercel, Supabase and Neon configuration interfaces/adapters exist; actual access has not been established in this phase. Keep unverified connections blocked.
7. Finish profile propagation where needed, including MCP callers, and ensure API projects have explicit endpoint-contract verification rather than relying on HTML rendering in the release worker.
8. Review concurrency and release races, preview credential isolation, task scope coverage and stale approval invalidation in the real workflow.
9. Add scheduled backoffice backups and test an isolated restore. The PostgreSQL volume persists, but an independently verified backup/restore procedure is not yet installed.
10. Push a feature PR, run the new GitHub CI workflow with PostgreSQL, verify a real preview, then deploy. Do not approve a real release through a human account on the user's behalf.
11. Update the handoff and run fresh live audits after deployment. SANVIC source repairs remain a separate, preview-reviewed task.

## Provider identity finding

The current Cloudflare CLI identity is `agent-for-hire@agentmail.to`, and its default login could not see `merqato.digital`. Using the retained VPS DNS-management token with the **cf CLI** verified the active zone:

- Zone: `5c388665d6491a5054e091c0824eeab1`.
- Account: `4322261acf290539b992fbd803039ca7` (MerQato Digital).
- Plan reported: Free Website, price 0.

Use that explicitly verified mapping and authorized token source; do not assume the currently logged-in CLI account owns every resource. When interacting with Cloudflare, continue to use cf CLI unless a project has Wrangler configuration.

All work remains within the existing VPS and free service allowances. No paid plans, paid models or billable overages were enabled.
