# Personal workstation release status

The user replaced partner onboarding with a no-login personal tool. The deployed design is documented in [personal-workstation.md](personal-workstation.md).

The public workstation uses browser localStorage for project links/tasks and IndexedDB for 20 audit versions. AI uses the user's own browser-configured key. In open mode the server does not initialize PostgreSQL, accounts, a credential vault, provider publishing or database recovery. No shared server records or management credentials are exposed.

Earlier authenticated backoffice modules remain dormant and covered by integration tests. They are not part of the enabled public workstation. Real-provider automated preview/publish orchestration, cross-device archives, partner accounts and unattended database backups are outside this simplified release.

The existing VPS hosts TourForge behind its existing Coolify/Cloudflare route. Customer databases were not connected or modified. No paid plans, paid models or new billable services were enabled.

Verification includes typecheck, regression tests, build, endpoint tests, Chromium checks, no-login persistence/recovery journeys and dependency audit. Production deployment and final live evidence are recorded in the workspace handoff after publication.