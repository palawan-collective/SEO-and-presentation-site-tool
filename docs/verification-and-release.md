# Verification and release workflow

TourForge is an internal diagnostic and repair assistant. An A score is not proof of complete security, accessibility, conversion quality or a safe deployment.

## Measured coverage

- Every successful HTML audit attempts a real browser render before scoring page content. Render failures leave content checks unknown rather than reporting absent content as a confirmed defect.
- Evidence compares raw and rendered H1 and CTA counts, records its source and confidence, checks visible field labels, control names, fragment targets, JavaScript errors, password-form transport and horizontal overflow at 1280px and 390px.
- Up to five same-origin navigation URLs are sampled with bounded GET requests. Logout, destructive-looking routes, downloads, query URLs and fragments are excluded. This is a sample, not an exhaustive crawl or a form submission test.
- Lighthouse measures performance, accessibility, SEO and best practices and returns individual failing audits. Performance measurements vary with machine load; compare repeated runs under comparable conditions.
- Passive security examines headers, TLS, cookies, mixed content, exposure hints and form hints. The badge says **Passive Scan Checked** and does not certify application security.
- Direct HTTP requests and browser/Lighthouse traffic enforce public-address checks at connection time. Browser inspection uses a local restricted proxy; private targets, disallowed ports and DNS rebinding to private addresses are blocked. Service workers are disabled during inspection.

## Endpoint access

The personal deployment uses `TOURFORGE_ACCESS_MODE=open`: no login and no capture token. AI requests use the key entered in browser Settings. Requests retain public-target checks, resource limits, JSON-only writes and cross-origin protection. The server Ollama bridge and all backoffice account, credential and publishing APIs are disabled in this mode. Optional token mode remains available for separate private deployments.

`GET /api/readiness` reports access mode, browser availability and the deployed frontend build ID without revealing credentials.

`POST /api/audit` accepts `{ "url": "https://…" }` and returns the validated audit with optional `verification` evidence.

`POST /api/capture` returns screenshots and page facts. Audit, capture and relay requests have rate, body, time and resource limits.

`POST /api/verify-preview` accepts `{ "url": "https://preview…", "baseline": <AuditResult> }`. It re-audits the preview, reports resolved findings and regressions, and always returns `humanReviewRequired: true` and `productionPublishAllowed: false`. Unknown or incomplete automated evidence cannot establish a passing comparison. It does not push code, change DNS or contact customer databases.

## Safe changes

1. Record the baseline repository commit, deployment/build ID, domain routing, database project/environment and migration version. GitHub owns code/configuration; the database owns live data.
2. Export the current project. New exports contain the original screenshots, findings and generated reports; credentials are excluded. Import validates screenshot payloads. Legacy imports do not silently substitute sample screenshots.
3. Make a focused branch and preview deployment. Keep production and preview data separate. Never run destructive migrations as part of a visual fix.
4. Run `npm ci`, `npm run lint`, `npm run selftest`, `npm run build`, `npm run test:endpoints`, `npm run test:browser`, and `npm audit --omit=dev`. Browser tests require Chromium (`npx playwright-core install --with-deps chromium`, or the system executable).
5. Compare the preview with the baseline in Step 2. Inspect the actual preview on desktop and mobile. Complete forms, booking/contact journeys, keyboard navigation and authenticated role tests using authorized test accounts.
6. Confirm the intended commit, hosting project and data environment, then publish that verified version. Check the public URL and readiness build ID after deployment.
7. Retain the previous deployment and appropriate data backups. Code rollback is separate from database recovery; never replace live data simply to restore an interface.

The `TourForge Quality` workflow runs checks on pull requests and main. Configure the `verify` job as a required branch check. A hosting webhook alone does not wait for CI; merge only a checked branch. Existing repair tooling remains bounded and never edits arbitrary application code or pushes to main automatically.

## Explicitly unverified without further access

- Authentication/session behavior, role isolation, Supabase RLS, Neon/database grants and migrations.
- Business correctness of forms, payments, bookings, external APIs and authenticated journeys.
- Complete accessibility, every route/device, field Core Web Vitals and real conversion outcomes.
- Deployment/database identity on external hosting accounts unless those account identifiers have been independently checked.

These remain unknown/manual checks in the UI and AI evidence. Provider adapters and the agent workstation are a later phase; this release adds no customer database connections or paid services.
