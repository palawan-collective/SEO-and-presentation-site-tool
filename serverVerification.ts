import type { Page } from 'playwright-core';
import { MANUAL_VERIFICATION_CHECKS, SiteVerification, VerificationCheck } from './src/audit/verification.ts';
import { parseHtmlWithCheerio } from './src/audit/htmlFindings.ts';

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

export async function verifyNavigationLinks(verification: SiteVerification, fetchPage: (url: string) => Promise<{ statusCode: number; text: string; contentType: string }>): Promise<void> {
  await Promise.all(verification.links.map(async link => {
    try {
      const result = await fetchPage(link.url);
      link.status = result.statusCode;
      if (/text\/html/i.test(result.contentType)) link.title = parseHtmlWithCheerio(result.text).title.slice(0, 200);
    } catch { link.error = 'Page could not be checked; review manually.'; }
  }));
  const broken = verification.links.filter(l => l.status !== null && l.status >= 400);
  const failed = verification.links.filter(l => l.status === null);
  const titles = verification.links.map(l => l.title).filter(Boolean);
  const duplicates = titles.length - new Set(titles).size;
  verification.checks.unshift({ id: 'navigation-pages', label: 'Sampled navigation pages respond successfully', status: broken.length ? 'fail' : failed.length || !verification.links.length ? 'unknown' : 'pass', evidence: `${verification.links.length} same-origin pages sampled; ${broken.length} returned HTTP errors; ${failed.length} could not be checked. A successful response does not prove a complete user journey.`, source: 'Bounded same-origin GET requests', confidence: 'high' },
    { id: 'duplicate-titles', label: 'Sampled pages have distinct titles', status: duplicates ? 'warn' : titles.length > 1 ? 'pass' : 'unknown', evidence: `${duplicates} repeated titles across ${titles.length} sampled HTML pages. JavaScript route titles may require manual verification.`, source: 'Sampled server HTML', confidence: 'medium' });
}
