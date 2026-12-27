import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { spawn } from 'node:child_process';
import lighthouse from 'lighthouse';
import { chromium } from 'playwright-core';
import { inspectRenderedPage, verifyNavigationLinks } from './serverVerification.ts';
import type { SiteVerification } from './src/audit/verification.ts';
import { fetchPublic, createPublicLookup } from './serverFetch.ts';
import { startBrowserProxy } from './serverBrowserProxy.ts';
import {
  CHROME_USER_AGENT,
  CHROMIUM_FLAGS,
  SsrfBlockedError,
  attachPublicUrlRouteFilter,
  isPrivateOrBlockedIp,
  validatePublicTargetUrl,
} from './serverShared.ts';
import {
  AI_CRAWLER_BOTS,
  buildEntityCompletenessFromParsed,
  parseRobotsAiBots,
} from './src/audit/aiReadiness.ts';
import {
  buildAutomatedFindings,
  evaluateHostSwitch,
  inspectHtmlContent,
  parseHtmlWithCheerio,
} from './src/audit/htmlFindings.ts';
import {
  collectBookDirectFacts,
  upsertBookDirectFinding,
} from './src/audit/bookDirect.ts';
import {
  PassiveTlsInfo,
  analyzePassiveSecurity,
} from './src/audit/securityFindings.ts';
import {
  AiReadinessResult,
  AuditFinding,
  AuditNote,
  AuditResult,
  AuditResultSchema,
  ContentSource,
  FindingStatus,
  ParsedHtmlFacts,
  SpeedMetrics,
  SpeedOpportunity,
} from './src/audit/types.ts';

export { SsrfBlockedError, isPrivateOrBlockedIp, validatePublicTargetUrl };

export const CHROMIUM_EXECUTABLE_CANDIDATES = [
  process.env.PLAYWRIGHT_EXECUTABLE_PATH?.trim() || '',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome-stable',
  chromium.executablePath(),
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
].filter((candidate): candidate is string => Boolean(candidate));

export function resolveChromiumExecutable(): string | null {
  for (const candidate of CHROMIUM_EXECUTABLE_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

interface SafeFetchResult {
  finalUrl: string;
  statusCode: number;
  ttfbMs: number;
  bytes: number;
  text: string;
  contentType: string;
  headers?: Record<string, string>;
  setCookies?: string[];
}

export async function fetchWithSsrfProtection(
  initialUrl: string,
  options: {
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    headersOnly?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;
  const headersOnly = options.headersOnly ?? false;

  let currentUrl = initialUrl;
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (controller.signal.aborted) {
        throw new Error('Request aborted.');
      }
      await validatePublicTargetUrl(currentUrl);
      const startTime = Date.now();
      const response = await fetchPublic(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'User-Agent': CHROME_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location) {
          throw new Error(`Redirect (${response.status}) had no destination URL.`);
        }
        if (hop === maxRedirects) {
          throw new Error(`Exceeded maximum of ${maxRedirects} redirects.`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      const ttfbMs = Date.now() - startTime;
      const contentType = response.headers.get('content-type') || '';
      const capturedHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        capturedHeaders[key.toLowerCase()] = value;
      });
      const getSetCookie = (
        response.headers as unknown as { getSetCookie?: () => string[] }
      ).getSetCookie;
      const setCookies =
        typeof getSetCookie === 'function'
          ? getSetCookie.call(response.headers)
          : capturedHeaders['set-cookie']
          ? [capturedHeaders['set-cookie']]
          : [];

      if (headersOnly) {
        await response.body?.cancel().catch(() => {});
        return {
          finalUrl: currentUrl,
          statusCode: response.status,
          ttfbMs,
          bytes: 0,
          text: '',
          contentType,
          headers: capturedHeaders,
          setCookies,
        };
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          const remaining = maxBytes - totalBytes;
          if (remaining <= 0) {
            await reader.cancel().catch(() => {});
            break;
          }
          if (value.byteLength > remaining) {
            chunks.push(value.subarray(0, remaining));
            totalBytes += remaining;
            await reader.cancel().catch(() => {});
            break;
          }
          chunks.push(value);
          totalBytes += value.byteLength;
        }
      }

      const combined = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      const text = combined.toString('utf8');

      return {
        finalUrl: currentUrl,
        statusCode: response.status,
        ttfbMs,
        bytes: totalBytes,
        text,
        contentType,
        headers: capturedHeaders,
        setCookies,
      };
    }

    throw new Error('Too many redirects.');
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(
        options.signal?.aborted
          ? 'Audit deadline reached.'
          : `Request timed out after ${Math.round(timeoutMs / 1000)}s.`
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export function parseRobotsAllowsIndexing(robotsContent: string): boolean {
  // Robots.txt groups: several consecutive User-agent lines share one rule
  // set. A blanket "Disallow: /" inside a group that includes the * agent
  // blocks indexing even when the * line is not the only agent in the group.
  const groups: Array<{
    appliesToAll: boolean;
    rules: Array<{ type: 'allow' | 'disallow'; path: string }>;
  }> = [];
  let current: { appliesToAll: boolean; rules: Array<{ type: 'allow' | 'disallow'; path: string }> } | null =
    null;
  let lastLineWasAgent = false;

  for (const rawLine of robotsContent.split(/\r?\n/)) {
    const clean = rawLine.split('#')[0].trim();
    if (!clean) {
      lastLineWasAgent = false;
      continue;
    }
    const colonIdx = clean.indexOf(':');
    if (colonIdx === -1) continue;
    const directive = clean.slice(0, colonIdx).trim().toLowerCase();
    const value = clean.slice(colonIdx + 1).trim();

    if (directive === 'user-agent') {
      const agent = value.toLowerCase();
      if (!current || !lastLineWasAgent) {
        current = { appliesToAll: agent === '*', rules: [] };
        groups.push(current);
      } else {
        current.appliesToAll = current.appliesToAll || agent === '*';
      }
      lastLineWasAgent = true;
    } else if ((directive === 'allow' || directive === 'disallow') && current) {
      lastLineWasAgent = false;
      if (value) {
        current.rules.push({ type: directive, path: value });
      }
    } else {
      lastLineWasAgent = false;
    }
  }

  const wildcardGroups = groups.filter((group) => group.appliesToAll);
  const blocked = wildcardGroups.some(
    (group) =>
      group.rules.some((rule) => rule.type === 'disallow' && rule.path === '/') &&
      !group.rules.some((rule) => rule.type === 'allow' && rule.path === '/')
  );
  return !blocked;
}

async function getRandomFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Could not allocate free port for browser audit.')));
      }
    });
  });
}

function formatSavings(ms?: number, bytes?: number): string {
  if (typeof ms === 'number' && ms >= 100) {
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
  }
  if (typeof bytes === 'number' && bytes >= 1024) {
    return bytes >= 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
      : `${Math.round(bytes / 1024)} KB`;
  }
  return '';
}

async function runLighthouseAudit(
  targetUrl: string,
  signal?: AbortSignal
): Promise<{ speed: SpeedMetrics | null; reason: string | null }> {
  if (signal?.aborted) {
    return { speed: null, reason: 'Audit timed out before speed test completed.' };
  }
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    return {
      speed: null,
      reason: 'No Chromium found. Set PLAYWRIGHT_EXECUTABLE_PATH.',
    };
  }

  let port: number;
  try {
    port = await getRandomFreePort();
  } catch (err) {
    return {
      speed: null,
      reason: err instanceof Error ? err.message : 'Unable to allocate debugging port.',
    };
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tourforge-lh-'));
  let proxy: Awaited<ReturnType<typeof startBrowserProxy>> | null = null;
  let proc: ReturnType<typeof spawn> | null = null;
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  try {
    proxy = await startBrowserProxy();
    proc = spawn(
      executablePath,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        ...CHROMIUM_FLAGS,
        ...proxy.flags,
        `--user-data-dir=${userDataDir}`,
      ],
      {
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'ignore', 'pipe'],
      }
    );

    const runPromise = (async (): Promise<SpeedMetrics> => {
      await new Promise<void>((resolve, reject) => {
        if (!proc) {
          reject(new Error('Browser failed to start.'));
          return;
        }
        let stderrBuf = '';
        const bootTimer = setTimeout(() => {
          reject(new Error('Timed out waiting for Chromium debugging port.'));
        }, 15000);

        proc.once('error', (err) => {
          clearTimeout(bootTimer);
          reject(err);
        });
        proc.once('exit', (code) => {
          clearTimeout(bootTimer);
          reject(new Error(`Browser exited early (code ${code ?? 'unknown'}).`));
        });
        proc.stderr?.on('data', (chunk) => {
          stderrBuf += chunk.toString();
          if (/DevTools listening on ws:\/\/127\.0\.0\.1:\d+/.test(stderrBuf)) {
            clearTimeout(bootTimer);
            resolve();
          }
        });
      });

      const runnerResult = await lighthouse(targetUrl, {
        port,
        output: 'json',
        onlyCategories: ['performance', 'seo', 'accessibility', 'best-practices'],
        formFactor: 'mobile',
        throttlingMethod: 'provided',
        logLevel: 'error',
      });

      const lhr = runnerResult?.lhr;
      if (!lhr) {
        throw new Error('Lighthouse returned an empty report.');
      }

      const runtimeErr = lhr.runtimeError?.message;
      if (runtimeErr && lhr.categories.performance?.score === null) {
        throw new Error(runtimeErr);
      }

      const toScore = (val: number | null | undefined): number | null =>
        typeof val === 'number' && Number.isFinite(val) ? Math.round(val * 100) : null;

      const numAudit = (id: string): number | null => {
        const val = lhr.audits?.[id]?.numericValue;
        return typeof val === 'number' && Number.isFinite(val) ? val : null;
      };

      const rawOpps: Array<{ opp: SpeedOpportunity; rankScore: number }> = [];
      for (const [id, auditItem] of Object.entries(lhr.audits || {})) {
        const details = auditItem.details as
          | {
              type?: string;
              overallSavingsMs?: number;
              overallSavingsBytes?: number;
            }
          | undefined;
        if (!details || details.type !== 'opportunity') continue;
        const ms = typeof details.overallSavingsMs === 'number' ? details.overallSavingsMs : 0;
        const bytes = typeof details.overallSavingsBytes === 'number' ? details.overallSavingsBytes : 0;
        if (ms <= 50 && bytes <= 10240) continue;
        const savingsText = formatSavings(ms, bytes);
        if (!savingsText) continue;
        rawOpps.push({
          opp: {
            id,
            title: auditItem.title || id,
            savingsText,
          },
          rankScore: ms + bytes / 1024,
        });
      }

      rawOpps.sort((a, b) => b.rankScore - a.rankScore);

      return {
        diagnostics: Object.entries(lhr.audits || {}).filter(([, item]) => typeof item.score === 'number' && item.score < 1 && !['manual', 'informative', 'notApplicable'].includes(item.scoreDisplayMode || '')).slice(0, 20).map(([id, item]) => ({ id, title: item.title, description: item.description.slice(0, 800), score: item.score as number })),
        scores: {
          performance: toScore(lhr.categories?.performance?.score),
          seo: toScore(lhr.categories?.seo?.score),
          accessibility: toScore(lhr.categories?.accessibility?.score),
          bestPractices: toScore(lhr.categories?.['best-practices']?.score),
        },
        fcpMs: numAudit('first-contentful-paint'),
        lcpMs: numAudit('largest-contentful-paint'),
        cls: numAudit('cumulative-layout-shift'),
        tbtMs: numAudit('total-blocking-time'),
        speedIndexMs: numAudit('speed-index'),
        totalByteWeight: numAudit('total-byte-weight'),
        opportunities: rawOpps.slice(0, 3).map((item) => item.opp),
      };
    })();

    let onExternalAbort: (() => void) | null = null;
    const timeoutPromise = new Promise<SpeedMetrics>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error('Speed audit timed out after 90 seconds.'));
      }, 90000);
      if (signal) {
        onExternalAbort = () => reject(new Error('Audit timed out before speed test completed.'));
        if (signal.aborted) {
          onExternalAbort();
        } else {
          signal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }
    });

    const speed = await Promise.race([runPromise, timeoutPromise]);
    if (onExternalAbort && signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
    return { speed, reason: null };
  } catch (err) {
    return {
      speed: null,
      reason: err instanceof Error ? err.message : 'Speed test failed to complete.',
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (proc) {
      if (process.platform !== 'win32' && proc.pid) {
        try {
          process.kill(-proc.pid, 'SIGKILL');
        } catch {
          try {
            proc.kill('SIGKILL');
          } catch {
            // Process already exited
          }
        }
      } else if (!proc.killed) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure
    }
    await proxy?.close();
  }
}

export class AuditQueueFullError extends Error {
  statusCode = 503;
  constructor(message = 'Audit queue is full, try again in a minute') {
    super(message);
  }
}

export class AuditJobSkippedError extends Error {
  constructor(message = 'Client disconnected before audit started') {
    super(message);
  }
}

export const MAX_AUDIT_PENDING = 4;
export const AUDIT_OVERALL_DEADLINE_MS = 150_000;
let pendingAuditCount = 0;

// Strict concurrency-1 queue for CPU-heavy Lighthouse audits (max 4 pending)
let auditQueueTail: Promise<unknown> = Promise.resolve();

export function enqueueAudit(
  rawUrl: string,
  options: { shouldSkip?: () => boolean; deadlineMs?: number } = {}
): Promise<AuditResult> {
  if (pendingAuditCount >= MAX_AUDIT_PENDING) {
    return Promise.reject(new AuditQueueFullError());
  }
  pendingAuditCount++;
  const runJob = () => {
    if (options.shouldSkip?.()) {
      return Promise.reject(new AuditJobSkippedError());
    }
    return executeFullSiteAudit(rawUrl, { deadlineMs: options.deadlineMs });
  };
  const next = auditQueueTail
    .then(runJob, runJob)
    .finally(() => {
      pendingAuditCount = Math.max(0, pendingAuditCount - 1);
    });
  auditQueueTail = next.catch(() => {});
  return next;
}

const JS_SHELL_HARD_CAP_MS = 45_000;

function sampledPagePath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname || '/'}${u.search}`;
  } catch {
    return url.length > 48 ? `${url.slice(0, 45)}...` : url;
  }
}

// Same thresholds as the on-page findings: title 30–60 (warn to 75), meta
// description 70–160 (warn to 200), exactly one H1, and no noindex anywhere.
export function summarizeSampledPageProblems(
  links: NonNullable<AuditResult['verification']>['links']
): Record<string, string> {
  const sampled = links.filter(
    (l) => l.status !== null && l.status < 400 && typeof l.titleLength === 'number'
  );
  if (sampled.length === 0) return {};

  const out: Record<string, string> = {};
  const detail = (l: (typeof sampled)[number]): string => sampledPagePath(l.url);

  const titleProblems = sampled.filter(
    (l) => (l.titleLength as number) < 30 || (l.titleLength as number) > 60
  );
  if (titleProblems.length > 0) {
    out['seo-title-length'] = `Sampled pages: ${titleProblems.length} of ${sampled.length} have titles outside 30–60 chars (${titleProblems
      .slice(0, 5)
      .map((l) => `${detail(l)} ${(l.titleLength as number) === 0 ? 'missing' : `${l.titleLength} chars`}`)
      .join(', ')})`;
  }

  const descProblems = sampled.filter(
    (l) =>
      typeof l.metaDescriptionLength === 'number' &&
      ((l.metaDescriptionLength as number) < 70 || (l.metaDescriptionLength as number) > 160)
  );
  if (descProblems.length > 0) {
    out['seo-meta-description'] = `Sampled pages: ${descProblems.length} of ${sampled.length} have meta descriptions outside 70–160 chars (${descProblems
      .slice(0, 5)
      .map(
        (l) =>
          `${detail(l)} ${(l.metaDescriptionLength as number) === 0 ? 'missing' : `${l.metaDescriptionLength} chars`}`
      )
      .join(', ')})`;
  }

  const h1Problems = sampled.filter((l) => typeof l.h1Count === 'number' && l.h1Count !== 1);
  if (h1Problems.length > 0) {
    out['seo-h1-single'] = `Sampled pages: ${h1Problems.length} of ${sampled.length} have an H1 problem (${h1Problems
      .slice(0, 5)
      .map((l) => `${detail(l)} ${(l.h1Count as number) === 0 ? 'no H1' : `${l.h1Count} H1s`}`)
      .join(', ')})`;
  }

  const noindexPages = sampled.filter((l) => l.noindex === true);
  if (noindexPages.length > 0) {
    out['seo-noindex'] = `Sampled pages: ${noindexPages.length} of ${sampled.length} carry a noindex directive (${noindexPages
      .slice(0, 5)
      .map(detail)
      .join(', ')})`;
  }

  return out;
}

const SAMPLED_PROBLEM_ESCALATION: Record<string, FindingStatus> = {
  'seo-noindex': 'fail',
  'seo-title-length': 'warn',
  'seo-meta-description': 'warn',
  'seo-h1-single': 'warn',
};

const STATUS_SEVERITY_ORDER: Record<FindingStatus, number> = {
  pass: 0,
  unknown: 1,
  warn: 2,
  fail: 3,
};

export function appendSampledPageEvidence(
  findings: AuditFinding[],
  links: NonNullable<AuditResult['verification']>['links']
): void {
  const summaries = summarizeSampledPageProblems(links);
  for (const finding of findings) {
    const extra = summaries[finding.id];
    if (extra && !finding.evidence.includes(extra)) {
      finding.evidence = `${finding.evidence} ${extra}`;
    }
    // A problem found on a sampled interior page must not stay evidence-only:
    // it escalates the homepage finding's status (and therefore the score).
    // noindex on any sampled page is a fail; title/description/H1 problems on
    // sampled pages warn. Never downgrade an existing, stronger verdict.
    const target = extra ? SAMPLED_PROBLEM_ESCALATION[finding.id] : undefined;
    if (
      target &&
      STATUS_SEVERITY_ORDER[target] > STATUS_SEVERITY_ORDER[finding.status]
    ) {
      finding.status = target;
    }
  }
}

export async function renderPageWithPlaywright(
  targetUrl: string,
  signal?: AbortSignal,
  onVerified?: (verification: SiteVerification) => void
): Promise<string> {
  if (signal?.aborted) {
    throw new Error('Audit timed out before page render completed.');
  }
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('No Chromium found. Set PLAYWRIGHT_EXECUTABLE_PATH.');
  }

  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let proxy: Awaited<ReturnType<typeof startBrowserProxy>> | null = null;
  let deadlineHandle: ReturnType<typeof setTimeout> | null = null;
  let onExternalAbort: (() => void) | null = null;

  const closeBrowserSafely = async () => {
    const active = browser;
    browser = null;
    if (active) {
      await active.close().catch(() => {});
    }
  };

  try {
    const deadlinePromise = new Promise<never>((_, reject) => {
      deadlineHandle = setTimeout(() => {
        void closeBrowserSafely();
        reject(new Error('JavaScript page render timed out after 45 seconds.'));
      }, JS_SHELL_HARD_CAP_MS);
      if (signal) {
        onExternalAbort = () => {
          void closeBrowserSafely();
          reject(new Error('Audit timed out before page render completed.'));
        };
        if (signal.aborted) {
          onExternalAbort();
        } else {
          signal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }
    });

    const renderWork = async (): Promise<string> => {
      proxy = await startBrowserProxy();
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: [...CHROMIUM_FLAGS, ...proxy.flags],
      });

      const context = await browser.newContext({
        serviceWorkers: 'block',
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        userAgent: CHROME_USER_AGENT,
      });

      const page = await context.newPage();
      let runtimeErrors = 0;
      page.on('pageerror', () => { runtimeErrors++; });
      const routeFilter = await attachPublicUrlRouteFilter(page);

      const response = await page.goto(targetUrl, {
        waitUntil: 'load',
        timeout: 25_000,
      });

      const blockedNavError = routeFilter.getBlockedNavigationError();
      if (blockedNavError) {
        throw new SsrfBlockedError(blockedNavError, 403);
      }

      await validatePublicTargetUrl(page.url());

      if (response && (response.status() === 403 || response.status() === 429 || response.status() === 503)) {
        throw new Error(`HTTP_${response.status()}`);
      }

      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      const html = await page.content();
      if (onVerified) onVerified(await inspectRenderedPage(page, runtimeErrors));
      return html;
    };

    return await Promise.race([renderWork(), deadlinePromise]);
  } finally {
    if (deadlineHandle) clearTimeout(deadlineHandle);
    if (onExternalAbort && signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
    await closeBrowserSafely();
    await (proxy as Awaited<ReturnType<typeof startBrowserProxy>> | null)?.close();
  }
}

export interface ResolveHtmlContentOptions {
  requestedUrl: string;
  finalUrl: string | null;
  httpStatus: number | null;
  html: string;
  fetchError: string | null;
  renderJsShell?: (url: string) => Promise<string>;
  verifyRendered?: boolean;
}

export interface HtmlContentResolution {
  renderedHtml?: string;
  contentSource: ContentSource;
  auditNotes: AuditNote[];
  redirectedFromHost?: string;
  parsed: ParsedHtmlFacts | null;
  contentError: string | null;
}

export async function resolveHtmlContent(
  options: ResolveHtmlContentOptions
): Promise<HtmlContentResolution> {
  const auditNotes: AuditNote[] = [];
  const hostSwitch = evaluateHostSwitch(options.requestedUrl, options.finalUrl);
  if (hostSwitch.note) {
    auditNotes.push(hostSwitch.note);
  }

  if (options.httpStatus === 403 || options.httpStatus === 429 || options.httpStatus === 503) {
    auditNotes.push({
      code: 'bot-wall',
      message: 'This site blocks automated checks, so content and speed checks could not be completed.',
    });
    return {
      contentSource: 'blocked',
      auditNotes,
      redirectedFromHost: hostSwitch.redirectedFromHost,
      parsed: null,
      contentError: 'This site blocks automated checks',
    };
  }

  if (options.fetchError) {
    return {
      contentSource: 'raw',
      auditNotes,
      redirectedFromHost: hostSwitch.redirectedFromHost,
      parsed: null,
      contentError: options.fetchError,
    };
  }

  const inspection = inspectHtmlContent(options.html, options.httpStatus);

  if (inspection.classification === 'bot-wall') {
    auditNotes.push({
      code: 'bot-wall',
      message: 'This site blocks automated checks, so content and speed checks could not be completed.',
    });
    return {
      contentSource: 'blocked',
      auditNotes,
      redirectedFromHost: hostSwitch.redirectedFromHost,
      parsed: null,
      contentError: 'This site blocks automated checks',
    };
  }

  if (inspection.classification === 'soft-404') {
    auditNotes.push({
      code: 'soft-404',
      message: 'This page returned a "not found" message instead of real site content.',
    });
    return {
      contentSource: 'raw',
      auditNotes,
      redirectedFromHost: hostSwitch.redirectedFromHost,
      parsed: null,
      contentError: 'Page returned a soft 404 (not found) message.',
    };
  }

  if (inspection.classification === 'js-shell' || options.verifyRendered) {
    if (options.renderJsShell) {
      try {
        const renderedHtml = await options.renderJsShell(options.finalUrl || options.requestedUrl);
        const renderedInspection = inspectHtmlContent(renderedHtml, 200);
        if (renderedInspection.classification === 'bot-wall') {
          auditNotes.push({
            code: 'bot-wall',
            message: 'This site blocks automated checks, so content and speed checks could not be completed.',
          });
          return {
            contentSource: 'blocked',
            auditNotes,
            redirectedFromHost: hostSwitch.redirectedFromHost,
            parsed: null,
            contentError: 'This site blocks automated checks',
          };
        }
        if (renderedInspection.classification === 'soft-404') {
          auditNotes.push({
            code: 'soft-404',
            message: 'This page returned a "not found" message instead of real site content.',
          });
          return {
            contentSource: 'raw',
            auditNotes,
            redirectedFromHost: hostSwitch.redirectedFromHost,
            parsed: null,
            contentError: 'Page returned a soft 404 (not found) message.',
          };
        }

        auditNotes.push({
          code: 'rendered',
          message: 'Read from the rendered page; this site builds its content with JavaScript.',
        });
        return {
          contentSource: 'rendered',
          renderedHtml,
          auditNotes,
          redirectedFromHost: hostSwitch.redirectedFromHost,
          parsed: parseHtmlWithCheerio(renderedHtml, options.finalUrl || options.requestedUrl),
          contentError: null,
        };
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          throw err;
        }
        if (err instanceof Error && /^HTTP_(?:403|429|503)$/.test(err.message)) {
          auditNotes.push({
            code: 'bot-wall',
            message: 'This site blocks automated checks, so content and speed checks could not be completed.',
          });
          return {
            contentSource: 'blocked',
            auditNotes,
            redirectedFromHost: hostSwitch.redirectedFromHost,
            parsed: null,
            contentError: 'This site blocks automated checks',
          };
        }
        auditNotes.push({
          code: 'render-failed',
          message: 'Could not load dynamic JavaScript content; content checks were marked Unknown.',
        });
        return {
          contentSource: 'raw',
          auditNotes,
          redirectedFromHost: hostSwitch.redirectedFromHost,
          parsed: null,
          contentError: 'Could not render JavaScript page content.',
        };
      }
    }

    auditNotes.push({
      code: 'render-failed',
      message: 'Could not load dynamic JavaScript content; content checks were marked Unknown.',
    });
    return {
      contentSource: 'raw',
      auditNotes,
      redirectedFromHost: hostSwitch.redirectedFromHost,
      parsed: null,
      contentError: 'Could not render JavaScript page content.',
    };
  }

  return {
    contentSource: 'raw',
    auditNotes,
    redirectedFromHost: hostSwitch.redirectedFromHost,
    parsed: parseHtmlWithCheerio(options.html, options.finalUrl || options.requestedUrl),
    contentError: null,
  };
}

export interface ResolveHtmlAndFindingsInput extends ResolveHtmlContentOptions {
  isHttps: boolean | null;
  ttfbMs: number | null;
  ttfbSampleCount: number;
  robotsTxt: AuditResult['robotsTxt'];
  sitemapXml: AuditResult['sitemapXml'];
  speed: SpeedMetrics | null;
  speedReason: string | null;
  xRobotsTag?: string | null;
}

export async function resolveHtmlContentAndFindings(
  input: ResolveHtmlAndFindingsInput
): Promise<HtmlContentResolution & { findings: AuditFinding[] }> {
  const resolution = await resolveHtmlContent(input);
  const isBlocked = resolution.contentSource === 'blocked';
  const findings = buildAutomatedFindings({
    isHttps: input.isHttps,
    fetchError: input.fetchError,
    contentError: resolution.contentError,
    ttfbMs: input.ttfbMs,
    ttfbSampleCount: input.ttfbSampleCount,
    parsed: resolution.parsed,
    homepageUrl: input.finalUrl || input.requestedUrl,
    robotsTxt: isBlocked
      ? { exists: null, allowsIndexing: null, reason: 'This site blocks automated checks' }
      : input.robotsTxt,
    sitemapXml: isBlocked
      ? { exists: null, reason: 'This site blocks automated checks' }
      : input.sitemapXml,
    speed: isBlocked ? null : input.speed,
    speedReason: isBlocked ? 'This site blocks automated checks' : input.speedReason,
    xRobotsTag: input.xRobotsTag ?? null,
  });

  return {
    ...resolution,
    findings,
  };
}

// TLS handshake failures caused by an untrusted/expired/mismatched certificate
// (as opposed to network failures) still prove the server presented a bad
// certificate, so the probe reports certificateValid: false with the reason
// instead of dropping all TLS information.
export function isTlsCertificateError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const message = err instanceof Error ? err.message : String(err ?? '');
  return (
    /^(?:CERT|ERR_SSL|ERR_TLS)/.test(code) ||
    /certificate|self[- ]signed/i.test(message)
  );
}

async function probePassiveTlsInfo(
  targetUrl: string,
  signal?: AbortSignal
): Promise<PassiveTlsInfo | null> {
  if (signal?.aborted) return null;
  let parsed: URL;
  try {
    parsed = await validatePublicTargetUrl(targetUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;

  const port = parsed.port ? Number(parsed.port) : 443;
  return await new Promise<PassiveTlsInfo | null>((resolve) => {
    let settled = false;
    const done = (val: PassiveTlsInfo | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const socket = tls.connect(
      {
        host: parsed.hostname,
        port,
        servername: parsed.hostname,
        rejectUnauthorized: true,
        lookup: createPublicLookup(),
        timeout: 3500,
      },
      () => {
        try {
          const protocol = socket.getProtocol() ?? null;
          const cipher = socket.getCipher()?.name ?? null;
          const cert = socket.getPeerCertificate();
          const validTo = cert?.valid_to ? String(cert.valid_to) : null;
          done({
            protocol,
            cipher,
            certificateValid: socket.authorized,
            validTo,
          });
        } catch {
          done(null);
        } finally {
          socket.end();
        }
      }
    );

    const onAbort = () => {
      socket.destroy();
      done(null);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    socket.on('timeout', () => {
      socket.destroy();
      done(null);
    });
    socket.on('error', (err: Error) => {
      socket.destroy();
      if (isTlsCertificateError(err)) {
        done({
          protocol: null,
          cipher: null,
          certificateValid: false,
          validTo: null,
          error: err.message,
        });
        return;
      }
      done(null);
    });
    socket.on('close', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    });
  });
}

export interface ExecuteAuditOptions {
  deadlineMs?: number;
  deps?: {
    validateUrl?: (url: string) => Promise<URL>;
    fetchHtml?: (
      url: string,
      opts: { timeoutMs?: number; maxBytes?: number; maxRedirects?: number; headersOnly?: boolean; signal?: AbortSignal }
    ) => Promise<SafeFetchResult>;
    renderJs?: (url: string, signal?: AbortSignal) => Promise<string>;
    runSpeed?: (
      url: string,
      signal?: AbortSignal
    ) => Promise<{ speed: SpeedMetrics | null; reason: string | null }>;
    probeTls?: (url: string, signal?: AbortSignal) => Promise<PassiveTlsInfo | null>;
  };
}

export async function executeFullSiteAudit(
  rawUrl: string,
  options: ExecuteAuditOptions = {}
): Promise<AuditResult> {
  const deadlineMs = options.deadlineMs ?? AUDIT_OVERALL_DEADLINE_MS;
  const validateUrl = options.deps?.validateUrl ?? validatePublicTargetUrl;
  const fetchHtml = options.deps?.fetchHtml ?? fetchWithSsrfProtection;
  const renderJs = options.deps?.renderJs ?? ((url: string, signal?: AbortSignal) =>
    renderPageWithPlaywright(url, signal, verification => { state.verification = verification; }));
  const runSpeed = options.deps?.runSpeed ?? runLighthouseAudit;

  // SSRF checks throw SsrfBlockedError -> handled by Express as 403/400.
  // Dead/unreachable public domains return partial AuditResult (never 500).
  const parsedInput = await validateUrl(rawUrl).catch((err) => {
    if (
      err instanceof SsrfBlockedError ||
      (err && typeof err === 'object' && 'statusCode' in err && Number((err as { statusCode: number }).statusCode) === 400)
    ) {
      throw err;
    }
    return { error: err instanceof Error ? err.message : 'Could not reach target domain.' };
  });

  if ('error' in parsedInput) {
    const findings = buildAutomatedFindings({
      isHttps: rawUrl.toLowerCase().startsWith('https://') ? true : null,
      fetchError: parsedInput.error,
      ttfbMs: null,
      ttfbSampleCount: 0,
      parsed: null,
      homepageUrl: null,
      robotsTxt: { exists: null, allowsIndexing: null, reason: parsedInput.error },
      sitemapXml: { exists: null, reason: parsedInput.error },
      speed: null,
      speedReason: parsedInput.error,
    });

    return AuditResultSchema.parse({
      schemaVersion: '1.0',
      requestedUrl: rawUrl,
      finalUrl: null,
      auditedAt: new Date().toISOString(),
      httpStatus: null,
      ttfbMs: null,
      ttfbSamplesMs: [],
      htmlBytes: null,
      isHttps: rawUrl.toLowerCase().startsWith('https://') ? true : null,
      fetchError: parsedInput.error,
      contentSource: 'raw',
      auditNotes: [],
      parsed: null,
      robotsTxt: { exists: null, allowsIndexing: null, reason: parsedInput.error },
      sitemapXml: { exists: null, reason: parsedInput.error },
      speed: null,
      speedReason: parsedInput.error,
      findings,
    });
  }

  const state: {
    verification?: SiteVerification;
    finalUrl: string | null;
    httpStatus: number | null;
    ttfbMs: number | null;
    ttfbSamplesMs: number[];
    htmlBytes: number | null;
    isHttps: boolean | null;
    fetchError: string | null;
    rawHtml: string;
    headers: Record<string, string>;
    setCookies: string[];
    headersChecked: boolean;
    tlsInfo: PassiveTlsInfo | null;
    contentResolution: HtmlContentResolution | null;
    robotsTxt: AuditResult['robotsTxt'];
    robotsContent: string | null;
    sitemapXml: AuditResult['sitemapXml'];
    llmsTxt: AiReadinessResult['llmsTxt'];
    speed: SpeedMetrics | null;
    speedReason: string | null;
  } = {
    finalUrl: parsedInput.toString(),
    httpStatus: null,
    ttfbMs: null,
    ttfbSamplesMs: [],
    htmlBytes: null,
    isHttps: parsedInput.protocol === 'https:',
    fetchError: null,
    rawHtml: '',
    headers: {},
    setCookies: [],
    headersChecked: false,
    tlsInfo: null,
    contentResolution: null,
    robotsTxt: { exists: null, allowsIndexing: null },
    robotsContent: null,
    sitemapXml: { exists: null },
    llmsTxt: { exists: null, url: null, bytes: null, preview: null },
    speed: null,
    speedReason: null,
  };

  const deadlineController = new AbortController();
  let deadlineHandle: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const buildResultFromState = (): AuditResult => {
    const resolution = state.contentResolution;
    const notes: AuditNote[] = [...(resolution?.auditNotes ?? [])];
    if (timedOut) {
      notes.push({
        code: 'timeout',
        message: 'Audit took too long; partial results',
      });
    }

    const contentError =
      resolution?.contentError ??
      (timedOut && !resolution ? 'Audit took too long; partial results' : null);

    const robotsTxt: AuditResult['robotsTxt'] =
      state.robotsTxt.exists === null && !state.robotsTxt.reason && timedOut
        ? { ...state.robotsTxt, reason: 'Audit took too long; partial results' }
        : state.robotsTxt;

    const sitemapXml: AuditResult['sitemapXml'] =
      state.sitemapXml.exists === null && !state.sitemapXml.reason && timedOut
        ? { ...state.sitemapXml, reason: 'Audit took too long; partial results' }
        : state.sitemapXml;

    const speedReason =
      state.speedReason ??
      (state.speed === null && timedOut ? 'Audit took too long; partial results' : null);

    const parsedFacts = resolution?.parsed ?? null;
    const baseFindings = buildAutomatedFindings({
      isHttps: state.isHttps,
      fetchError: state.fetchError,
      contentError,
      ttfbMs: state.ttfbMs,
      ttfbSampleCount: state.ttfbSamplesMs.length,
      parsed: parsedFacts,
      homepageUrl: state.finalUrl || rawUrl,
      robotsTxt,
      sitemapXml,
      speed: state.speed,
      speedReason,
      xRobotsTag: state.headers['x-robots-tag'] ?? null,
    });

    const security = analyzePassiveSecurity({
      finalUrl: state.finalUrl,
      isHttps: state.isHttps,
      html: resolution?.renderedHtml ?? state.rawHtml,
      headers: state.headers,
      setCookies: state.setCookies,
      robotsTxtContent: state.robotsContent,
      tlsInfo: state.tlsInfo,
      headersChecked: state.headersChecked,
      contentBlocked: resolution?.contentSource === 'blocked',
    });

    const findings: AuditFinding[] = [...baseFindings, ...security.findings];
    appendSampledPageEvidence(findings, state.verification?.links ?? []);

    // Re-compute the book-direct finding with the sampled pages' captured
    // facts (homepage + pages already sampled; no extra crawling).
    upsertBookDirectFinding(findings, {
      homepage: {
        url: state.finalUrl || rawUrl,
        readable: !!parsedFacts,
        facts: parsedFacts ? collectBookDirectFacts(parsedFacts, state.finalUrl || rawUrl) : null,
      },
      sampled: (state.verification?.links ?? []).map((l) => ({
        url: l.url,
        readable:
          l.status !== null &&
          (l.status as number) < 400 &&
          typeof l.titleLength === 'number' &&
          !!l.bookDirect,
        facts: l.bookDirect ?? null,
      })),
    });

    const aiReadiness: AiReadinessResult = {
      robotsChecked: robotsTxt.exists !== null,
      botAccess:
        robotsTxt.exists === null
          ? AI_CRAWLER_BOTS.map((b) => ({ ...b, status: 'unknown' }))
          : parseRobotsAiBots(state.robotsContent ?? ''),
      llmsTxt:
        state.llmsTxt.exists === null && !state.llmsTxt.reason && timedOut
          ? { ...state.llmsTxt, reason: 'Audit took too long; partial results' }
          : state.llmsTxt,
      entityCompleteness: buildEntityCompletenessFromParsed(parsedFacts),
    };

    return AuditResultSchema.parse({
      schemaVersion: '1.0',
      requestedUrl: rawUrl,
      finalUrl: state.finalUrl,
      verification: state.verification,
      auditedAt: new Date().toISOString(),
      httpStatus: state.httpStatus,
      ttfbMs: state.ttfbMs,
      ttfbSamplesMs: state.ttfbSamplesMs,
      htmlBytes: state.htmlBytes,
      isHttps: state.isHttps,
      fetchError: state.fetchError,
      contentSource: resolution?.contentSource ?? 'raw',
      auditNotes: notes,
      ...(resolution?.redirectedFromHost
        ? { redirectedFromHost: resolution.redirectedFromHost }
        : {}),
      aiReadiness,
      security,
      parsed: parsedFacts,
      robotsTxt,
      sitemapXml,
      speed: state.speed,
      speedReason,
      findings,
    });
  };

  // Passive single-endpoint TLS metadata inspection of the resolved HTTPS
  // endpoint (zero port scanning). Runs after the page fetch AND after a
  // failed page fetch: a bad certificate typically makes the content fetch
  // fail first, and without this probe the report would show the certificate
  // as "unknown" instead of failing it. The probe is metadata-only and never
  // relaxes certificate validation to fetch page content.
  const runTlsProbe = async (): Promise<void> => {
    if (state.tlsInfo || deadlineController.signal.aborted) return;
    const targetUrl = state.finalUrl || parsedInput.toString();
    let isHttpsTarget = false;
    try {
      isHttpsTarget = new URL(targetUrl).protocol === 'https:';
    } catch {
      isHttpsTarget = false;
    }
    if (!isHttpsTarget) return;
    const tlsProbeFn =
      options.deps?.probeTls ?? (options.deps?.fetchHtml ? null : probePassiveTlsInfo);
    if (!tlsProbeFn) return;
    state.tlsInfo = await tlsProbeFn(targetUrl, deadlineController.signal).catch(() => null);
  };

  const runPipeline = async (): Promise<AuditResult> => {
    try {
      const pageResp = await fetchHtml(parsedInput.toString(), {
        timeoutMs: 15000,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 5,
        signal: deadlineController.signal,
      });
      state.finalUrl = pageResp.finalUrl;
      state.httpStatus = pageResp.statusCode;
      state.ttfbSamplesMs.push(pageResp.ttfbMs);
      state.htmlBytes = pageResp.bytes;
      state.isHttps = new URL(pageResp.finalUrl).protocol === 'https:';
      state.rawHtml = pageResp.text;
      state.headers = pageResp.headers ?? {};
      state.setCookies = pageResp.setCookies ?? [];
      state.headersChecked = Boolean(pageResp.headers);

      if (pageResp.statusCode >= 400) {
        state.fetchError = `Website returned HTTP ${pageResp.statusCode}.`;
      } else if (!pageResp.text.trim()) {
        state.fetchError = 'Website returned an empty HTML document.';
      }

      // Passive single-endpoint TLS metadata inspection (only for resolved HTTPS endpoint, zero port scanning)
      await runTlsProbe();

      // Measure 2 more sequential requests to the resolved endpoint (total 3 samples, discard nothing, median)
      for (let i = 0; i < 2; i++) {
        if (deadlineController.signal.aborted) break;
        try {
          const probeResp = await fetchHtml(state.finalUrl, {
            timeoutMs: 10000,
            maxRedirects: 5,
            headersOnly: true,
            signal: deadlineController.signal,
          });
          state.ttfbSamplesMs.push(probeResp.ttfbMs);
        } catch {
          // Keep previously captured samples if an additional probe fails
        }
      }

      if (state.ttfbSamplesMs.length > 0) {
        const sorted = [...state.ttfbSamplesMs].sort((a, b) => a - b);
        state.ttfbMs = Math.round(sorted[Math.floor(sorted.length / 2)]);
      }
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw err;
      }
      if (!deadlineController.signal.aborted) {
        state.fetchError = err instanceof Error ? err.message : 'Unable to fetch target HTML.';
        // The page fetch failed (for example on an invalid TLS certificate),
        // so the success-path probe never ran. Probe TLS anyway so a bad
        // certificate is reported as a fail instead of an unknown.
        await runTlsProbe();
      }
    }

    if (deadlineController.signal.aborted) {
      return buildResultFromState();
    }

    state.contentResolution = await resolveHtmlContent({
      requestedUrl: rawUrl,
      finalUrl: state.finalUrl,
      httpStatus: state.httpStatus,
      html: state.rawHtml,
      fetchError: state.fetchError,
      renderJsShell: (url) => renderJs(url, deadlineController.signal),
      verifyRendered: options.deps ? !!options.deps.renderJs : true,
    });

    if (state.verification && !deadlineController.signal.aborted) {
      state.finalUrl = state.verification.finalUrl;
      const renderedSwitch = evaluateHostSwitch(rawUrl, state.finalUrl);
      if (renderedSwitch.note && !state.contentResolution.auditNotes.some(n => n.code === renderedSwitch.note?.code)) state.contentResolution.auditNotes.push(renderedSwitch.note);
      const rawFacts = parseHtmlWithCheerio(state.rawHtml, state.finalUrl);
      const rendered = state.contentResolution.parsed;
      state.verification.checks.unshift({ id: 'rendered-evidence', label: 'Server HTML compared with rendered content',
        status: 'pass', evidence: `H1 count: server ${rawFacts.h1Count}, rendered ${rendered?.h1Count ?? 'unknown'}. CTA count: server ${rawFacts.ctaTexts.length}, rendered ${rendered?.ctaTexts.length ?? 'unknown'}. On-page scoring uses rendered content; search indexing still depends on crawler rendering.`,
        source: 'Independent server fetch and Chromium DOM', confidence: 'high' });
      await verifyNavigationLinks(state.verification, url => fetchHtml(url, { timeoutMs: 5000, maxBytes: 256 * 1024, maxRedirects: 3, signal: deadlineController.signal }));
    }

    if (deadlineController.signal.aborted) {
      return buildResultFromState();
    }

    const isBlocked = state.contentResolution.contentSource === 'blocked';
    const isSoft404 = state.contentResolution.auditNotes.some((n) => n.code === 'soft-404');

    // Check robots.txt and sitemap.xml relative to final origin (skip when blocked by bot wall)
    const originUrl = new URL(state.finalUrl || parsedInput.toString()).origin;

    if (isBlocked) {
      state.robotsTxt = {
        exists: null,
        allowsIndexing: null,
        reason: 'This site blocks automated checks',
      };
      state.sitemapXml = {
        exists: null,
        reason: 'This site blocks automated checks',
      };
      state.llmsTxt = {
        exists: null,
        url: `${originUrl}/llms.txt`,
        bytes: null,
        preview: null,
        reason: 'This site blocks automated checks',
      };
    } else if (!state.fetchError || state.httpStatus !== null) {
      try {
        const robotsResp = await fetchHtml(`${originUrl}/robots.txt`, {
          timeoutMs: 10000,
          maxBytes: 512 * 1024,
          maxRedirects: 3,
          signal: deadlineController.signal,
        });
        if (robotsResp.statusCode >= 200 && robotsResp.statusCode < 300 && !/<html/i.test(robotsResp.text)) {
          state.robotsTxt = {
            exists: true,
            allowsIndexing: parseRobotsAllowsIndexing(robotsResp.text),
          };
          state.robotsContent = robotsResp.text;
        } else {
          state.robotsTxt = { exists: false, allowsIndexing: true };
          state.robotsContent = '';
        }
      } catch (err) {
        if (!deadlineController.signal.aborted) {
          state.robotsTxt = {
            exists: null,
            allowsIndexing: null,
            reason: err instanceof Error ? err.message : 'Unable to check robots.txt',
          };
        }
      }

      if (!deadlineController.signal.aborted) {
        try {
          const sitemapResp = await fetchHtml(`${originUrl}/sitemap.xml`, {
            timeoutMs: 10000,
            maxBytes: 2 * 1024 * 1024,
            maxRedirects: 3,
            signal: deadlineController.signal,
          });
          const looksXml =
            sitemapResp.statusCode >= 200 &&
            sitemapResp.statusCode < 300 &&
            (/<(urlset|sitemapindex)\b/i.test(sitemapResp.text) ||
              /xml/i.test(sitemapResp.contentType));
          state.sitemapXml = {
            exists: looksXml,
            reason: looksXml ? undefined : `No valid sitemap.xml (HTTP ${sitemapResp.statusCode})`,
          };

          // Fall back to the Sitemap: lines declared in robots.txt (same
          // SSRF-safe fetch path as every other audit request).
          if (!looksXml && state.robotsContent) {
            const robotsSitemapUrls = state.robotsContent
              .split(/\r?\n/)
              .map((line) => line.split('#')[0].trim())
              .filter((line) => /^sitemap:/i.test(line))
              .map((line) => line.slice(line.indexOf(':') + 1).trim())
              .filter(Boolean)
              .slice(0, 3);

            for (const candidate of robotsSitemapUrls) {
              if (deadlineController.signal.aborted) break;
              let candidateUrl: string;
              try {
                candidateUrl = new URL(candidate, originUrl).toString();
              } catch {
                continue;
              }
              try {
                const candResp = await fetchHtml(candidateUrl, {
                  timeoutMs: 10000,
                  maxBytes: 2 * 1024 * 1024,
                  maxRedirects: 3,
                  signal: deadlineController.signal,
                });
                const candLooksXml =
                  candResp.statusCode >= 200 &&
                  candResp.statusCode < 300 &&
                  (/<(urlset|sitemapindex)\b/i.test(candResp.text) ||
                    /xml/i.test(candResp.contentType));
                if (candLooksXml) {
                  state.sitemapXml = {
                    exists: true,
                    url: candidateUrl,
                    reason: `Found via Sitemap: line in robots.txt (${candidateUrl})`,
                  };
                  break;
                }
              } catch {
                // Try the next declared sitemap URL
              }
            }
          }
        } catch (err) {
          if (!deadlineController.signal.aborted) {
            state.sitemapXml = {
              exists: null,
              reason: err instanceof Error ? err.message : 'Unable to check sitemap.xml',
            };
          }
        }
      }

      if (!deadlineController.signal.aborted) {
        try {
          const llmsUrl = `${originUrl}/llms.txt`;
          const llmsResp = await fetchHtml(llmsUrl, {
            timeoutMs: 8000,
            maxBytes: 128 * 1024,
            maxRedirects: 3,
            signal: deadlineController.signal,
          });
          const trimmed = llmsResp.text.trim();
          const looksValidLlms =
            llmsResp.statusCode >= 200 &&
            llmsResp.statusCode < 300 &&
            trimmed.length > 0 &&
            !/^\s*<!doctype\s+html/i.test(trimmed) &&
            !/^\s*<html\b/i.test(trimmed);
          state.llmsTxt = {
            exists: looksValidLlms,
            url: llmsUrl,
            bytes: looksValidLlms ? llmsResp.bytes : null,
            preview: looksValidLlms ? trimmed.slice(0, 600) : null,
            reason: looksValidLlms ? undefined : `No /llms.txt found (HTTP ${llmsResp.statusCode})`,
          };
        } catch (err) {
          if (!deadlineController.signal.aborted) {
            state.llmsTxt = {
              exists: null,
              url: `${originUrl}/llms.txt`,
              bytes: null,
              preview: null,
              reason: err instanceof Error ? err.message : 'Unable to check /llms.txt',
            };
          }
        }
      }
    } else {
      state.robotsTxt = { exists: null, allowsIndexing: null, reason: state.fetchError };
      state.sitemapXml = { exists: null, reason: state.fetchError };
      state.llmsTxt = {
        exists: null,
        url: `${originUrl}/llms.txt`,
        bytes: null,
        preview: null,
        reason: state.fetchError,
      };
    }

    if (deadlineController.signal.aborted) {
      return buildResultFromState();
    }

    // Run open-source Lighthouse if main HTML loaded cleanly and was not blocked/soft-404
    if (isBlocked) {
      state.speedReason = 'This site blocks automated checks';
    } else if (isSoft404) {
      state.speedReason = 'Skipped speed test because the page returned a soft 404.';
    } else if (!state.fetchError && state.finalUrl) {
      const lh = await runSpeed(state.finalUrl, deadlineController.signal);
      if (!deadlineController.signal.aborted) {
        state.speed = lh.speed;
        state.speedReason = lh.reason;
      }
    } else {
      state.speedReason = state.fetchError || 'Skipped speed test because main page did not load.';
    }

    return buildResultFromState();
  };

  try {
    const deadlinePromise = new Promise<AuditResult>((resolve) => {
      deadlineHandle = setTimeout(() => {
        timedOut = true;
        deadlineController.abort();
        resolve(buildResultFromState());
      }, deadlineMs);
    });

    return await Promise.race([runPipeline(), deadlinePromise]);
  } finally {
    if (deadlineHandle) clearTimeout(deadlineHandle);
  }
}
