# Personal workstation

The requested deployment has no logins. Open TourForge at `/` and its workstation at `/backoffice`. Enter your own AI provider key in Settings; select OpenRouter Free and a confirmed free Vision model. Free routing enforces zero prompt/completion pricing and never falls back to a paid model.

The workstation keeps project links, preview URLs, notes and file-scope work reservations in browser localStorage. Audit drafts and screenshots are kept in IndexedDB, retaining the latest 20 versions per workspace. Refresh and later visits in the same browser retain the workspace. Older versions open in TourForge without replacing the history. Export JSON versions for independent backups; clearing browser storage or changing devices does not preserve local records. No server project archive or automatic cross-device sync is enabled.

GitHub remains the source of truth. The workstation links to pull requests, CI, the live site and the preview URL you enter. Task reservations are local reminders; coordinate agents through GitHub. Review previews and checks before merging. The public workspace cannot store provider management tokens, merge changes, deploy, restore databases or impersonate a release approver.

Deployment settings: `TOURFORGE_ACCESS_MODE=open`, `TOURFORGE_ORIGIN=https://audit.merqato.digital`, `TRUST_PROXY=true`. No backoffice database, vault key, administrator password or managed AI secret is required. Existing experimental PostgreSQL/provider modules remain dormant in open mode and do not initialize or connect. No customer database is attached. No Cloudflare DNS change, paid plan or new paid model is required.

Validation: lint, existing regression tests, build, endpoint tests, browser fixture tests, dormant backoffice integration tests, dependency audit, and `npm run test:personal`. The latter exercises no-login startup with an intentionally unusable database URL, blocked management endpoints, private-target and cross-origin restrictions, task persistence/isolation, draft refresh and old-version recovery in real Chromium.
