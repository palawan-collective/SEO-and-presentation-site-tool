import type { Page } from 'playwright-core';
import { MANUAL_VERIFICATION_CHECKS, SiteVerification, VerificationCheck } from './src/audit/verification.ts';
import { parseHtmlWithCheerio } from './src/audit/htmlFindings.ts';
import { collectBookDirectFacts } from './src/audit/bookDirect.ts';

export async function inspectRenderedPage(page: Page, runtimeErrors: number): Promise<SiteVerification> {
  const desktop = await page.evaluate<{ unnamedFields: number; unnamedControls: number; brokenFragments: number; insecureForms: number; formCount: number; overflow: boolean; urls: string[] }>(String.raw`(() => {
    const visible = (e) => e.getClientRects().length > 0;
    const named = (e) => !!(e.getAttribute('aria-label')?.trim() ||
      e.getAttribute('aria-labelledby')?.split(/\s+/).some(id => document.getElementById(id)?.textContent?.trim()) ||
      e.textContent?.trim() || e.querySelector('img[alt],svg title')?.getAttribute('alt') || e.querySelector('svg title')?.textContent?.trim());
    const fields = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea')].filter(visible);
    const unnamedFields = fields.filter(e => !Array.from(e.labels || []).some(label => label.textContent.trim()) && !e.getAttribute('aria-label')?.trim() && !e.getAttribute('aria-labelledby')?.split(/\s+/).some(id => document.getElementById(id)?.textContent?.trim()) && !e.getAttribute('title')?.trim()).length;
    const unnamedControls = [...document.querySelectorAll('button,a[href]')].filter(visible).filter(e => !named(e) && !e.value).length;
    const brokenFragments = [...document.querySelectorAll('a[href^="#"]')].filter(e => {
      const href = e.getAttribute('href') || '';
      if (href.length < 2 || /^#(?:\/|!)/.test(href)) return false;
      try { return !document.getElementById(decodeURIComponent(href.slice(1))) && !document.getElementsByName(href.slice(1)).length; } catch { return true; }
    }).length;
    const urls = [...document.querySelectorAll('a[href]')].map(e => e.href).filter(href => {
      try { const u = new URL(href); return u.origin === location.origin && !u.search && !u.hash && !/logout|signout|delete|remove|unsubscribe|download/i.test(u.pathname) && !/\.[a-z0-9]{2,5}$/i.test(u.pathname); } catch { return false; }
    });
    const passwordForms = [...document.querySelectorAll('form')].filter(f => f.querySelector('input[type=password]'));
    const insecureForms = passwordForms.filter(f => f.method.toLowerCase() !== 'post' || new URL(f.action || location.href, location.href).protocol !== 'https:').length;
    return { unnamedFields, unnamedControls, brokenFragments, insecureForms, formCount: document.forms.length,
      overflow: document.documentElement.scrollWidth > innerWidth + 2, urls: [...new Set(urls)].slice(0, 5) };
  })()`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2);
  const check = (id: string, label: string, count: number, detail: string): VerificationCheck => ({
    id, label, status: count ? 'warn' : 'pass', evidence: `${count} ${detail}`, source: 'Rendered browser inspection', confidence: 'high',
  });
  const result: SiteVerification = {
    checkedAt: new Date().toISOString(), finalUrl: page.url(),
    viewports: [{ width: 1280, height: 800, horizontalOverflow: desktop.overflow }, { width: 390, height: 844, horizontalOverflow: mobileOverflow }],
    checks: [check('visible-labels', 'Visible form fields have labels', desktop.unnamedFields, 'visible fields without a detected accessible label'),
      check('control-names', 'Links and buttons have accessible names', desktop.unnamedControls, 'visible controls without a detected name'),
      check('fragment-links', 'In-page links have matching targets', desktop.brokenFragments, 'fragment links without a matching target'),
      check('runtime-errors', 'Page JavaScript runs without uncaught errors', runtimeErrors, 'uncaught JavaScript errors during the initial load'),
      { id: 'responsive-overflow', label: 'Desktop and mobile layouts fit the viewport', status: desktop.overflow || mobileOverflow ? 'warn' : 'pass', evidence: `Horizontal overflow: desktop ${desktop.overflow}, mobile ${mobileOverflow}. Visual review is still required.`, source: '1280px and 390px browser viewports', confidence: 'high' },
      { id: 'password-forms', label: 'Password forms use HTTPS and POST', status: desktop.insecureForms ? 'fail' : 'pass', evidence: `${desktop.insecureForms} password forms with an insecure action or method; ${desktop.formCount} total forms inspected without submitting.`, source: 'Rendered DOM inspection', confidence: 'high' },
      ...MANUAL_VERIFICATION_CHECKS],
    links: desktop.urls.map(url => ({ url, status: null, title: '' })),
    scope: 'Homepage rendered at desktop and mobile sizes; up to five same-origin navigation pages sampled. No form submissions, authenticated account testing, or production changes.',
  };
  return result;
}

export interface SampledNavigationPageResult {
  statusCode: number;
  text: string;
  contentType: string;
  headers?: Record<string, string>;
}

const TITLE_PROBLEM = (n: number) => n < 30 || n > 60;
const DESCRIPTION_PROBLEM = (n: number) => n < 70 || n > 160;

export async function verifyNavigationLinks(verification: SiteVerification, fetchPage: (url: string) => Promise<SampledNavigationPageResult>): Promise<void> {
  await Promise.all(verification.links.map(async link => {
    try {
      const result = await fetchPage(link.url);
      link.status = result.statusCode;
      if (/text\/html/i.test(result.contentType)) {
        const facts = parseHtmlWithCheerio(result.text, link.url);
        link.title = facts.title.slice(0, 200);
        link.titleLength = facts.titleLength;
        link.metaDescriptionLength = facts.metaDescriptionLength;
        link.h1Count = facts.h1Count;
        link.noindex = facts.noindex || /noindex/i.test(result.headers?.['x-robots-tag'] ?? '');
        // Book-direct facts from the already-fetched HTML (no extra crawling).
        link.bookDirect = collectBookDirectFacts(facts, link.url);
      }
    } catch { link.error = 'Page could not be checked; review manually.'; }
  }));
  const broken = verification.links.filter(l => l.status !== null && l.status >= 400);
  const failed = verification.links.filter(l => l.status === null);
  const titles = verification.links.map(l => l.title).filter(Boolean);
  const duplicates = titles.length - new Set(titles).size;
  verification.checks.unshift({ id: 'navigation-pages', label: 'Sampled navigation pages respond successfully', status: broken.length ? 'fail' : failed.length || !verification.links.length ? 'unknown' : 'pass', evidence: `${verification.links.length} same-origin pages sampled; ${broken.length} returned HTTP errors; ${failed.length} could not be checked. A successful response does not prove a complete user journey.`, source: 'Bounded same-origin GET requests', confidence: 'high' },
    { id: 'duplicate-titles', label: 'Sampled pages have distinct titles', status: duplicates ? 'warn' : titles.length > 1 ? 'pass' : 'unknown', evidence: `${duplicates} repeated titles across ${titles.length} sampled HTML pages. JavaScript route titles may require manual verification.`, source: 'Sampled server HTML', confidence: 'medium' });

  // Same on-page checks as the homepage (title, description, H1, noindex) run
  // on each successfully sampled page, reporting which page has each problem.
  const pagePath = (url: string): string => {
    try {
      const u = new URL(url);
      return `${u.pathname || '/'}${u.search}`;
    } catch {
      return url.length > 48 ? `${url.slice(0, 45)}...` : url;
    }
  };
  const sampled = verification.links.filter(l => l.status !== null && (l.status as number) < 400 && typeof l.titleLength === 'number');
  if (sampled.length > 0) {
    const rank: Record<string, number> = { pass: 0, warn: 1, fail: 2, unknown: 3 };
    const worst = (statuses: Array<'pass' | 'warn' | 'fail'>): 'pass' | 'warn' | 'fail' =>
      statuses.reduce<'pass' | 'warn' | 'fail'>((acc, s) => (rank[s] > rank[acc] ? s : acc), 'pass');

    const titleProblems = sampled.filter(l => TITLE_PROBLEM(l.titleLength as number));
    const descProblems = sampled.filter(l => typeof l.metaDescriptionLength === 'number' && DESCRIPTION_PROBLEM(l.metaDescriptionLength as number));
    const descMissing = sampled.filter(l => typeof l.metaDescriptionLength !== 'number');
    const h1Problems = sampled.filter(l => typeof l.h1Count === 'number' && l.h1Count !== 1);
    const noindexPages = sampled.filter(l => l.noindex === true);

    verification.checks.unshift({
      id: 'navigation-noindex',
      label: 'Sampled pages are not blocked by noindex',
      status: noindexPages.length ? 'fail' : 'pass',
      evidence: noindexPages.length
        ? `noindex directive found on ${noindexPages.map(l => pagePath(l.url)).join(', ')} — these pages are excluded from search results.`
        : `No noindex directive on any of the ${sampled.length} sampled pages.`,
      source: 'Sampled server HTML & X-Robots-Tag headers',
      confidence: 'high',
    }, {
      id: 'navigation-h1',
      label: 'Sampled pages have a single main headline (H1)',
      status: worst(h1Problems.map(l => ((l.h1Count as number) > 1 ? 'warn' : 'fail'))),
      evidence: h1Problems.length
        ? `${h1Problems.length} of ${sampled.length} sampled pages have an H1 problem: ${h1Problems.map(l => `${pagePath(l.url)} (${(l.h1Count as number) === 0 ? 'no H1' : `${l.h1Count} H1 tags`})`).join(', ')}.`
        : `All ${sampled.length} sampled pages have exactly one H1.`,
      source: 'Sampled server HTML',
      confidence: 'medium',
    }, {
      id: 'navigation-meta-description',
      label: 'Sampled pages have meta descriptions (70–160 chars)',
      status: worst([
        ...descMissing.map(() => 'fail' as const),
        ...descProblems.map(l => (((l.metaDescriptionLength as number) > 0 && (l.metaDescriptionLength as number) <= 200) ? 'warn' as const : 'fail' as const)),
      ]),
      evidence: descProblems.length || descMissing.length
        ? `${descProblems.length + descMissing.length} of ${sampled.length} sampled pages have a meta description problem: ${[...descMissing, ...descProblems].map(l => `${pagePath(l.url)} (${typeof l.metaDescriptionLength === 'number' ? (l.metaDescriptionLength === 0 ? 'missing' : `${l.metaDescriptionLength} chars`) : 'missing'})`).join(', ')}.`
        : `All ${sampled.length} sampled pages have a 70–160 char meta description.`,
      source: 'Sampled server HTML',
      confidence: 'medium',
    }, {
      id: 'navigation-title-length',
      label: 'Sampled pages have page titles (30–60 chars)',
      status: worst(titleProblems.map(l => (((l.titleLength as number) > 0 && (l.titleLength as number) <= 75) ? 'warn' : 'fail'))),
      evidence: titleProblems.length
        ? `${titleProblems.length} of ${sampled.length} sampled pages have titles outside 30–60 chars: ${titleProblems.map(l => `${pagePath(l.url)} (${(l.titleLength as number) === 0 ? 'missing' : `${l.titleLength} chars`})`).join(', ')}.`
        : `All ${sampled.length} sampled pages have a 30–60 char title.`,
      source: 'Sampled server HTML',
      confidence: 'medium',
    });
  }

}
