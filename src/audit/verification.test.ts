import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicLookup } from '../../serverFetch';
import { resolveHtmlContent } from '../../serverAudit';
import { comparePreviewAudits, MANUAL_VERIFICATION_CHECKS, SiteVerification } from './verification';
import { migrateImportedBundle } from './bundleMigration';
import { verifyNavigationLinks, SampledNavigationPageResult } from '../../serverVerification';
import { startBrowserProxy } from '../../serverBrowserProxy';
import net from 'node:net';

const verification = (): SiteVerification => ({ checkedAt: new Date().toISOString(), finalUrl: 'https://example.com', viewports: [], checks: [], links: [], scope: 'Test' });

test('normal-looking server HTML is verified against rendered content when requested', async () => {
  const raw = '<html><body><div id="root">' + 'Loading a useful map. '.repeat(40) + '</div></body></html>';
  const result = await resolveHtmlContent({ requestedUrl: 'https://example.com', finalUrl: 'https://example.com', httpStatus: 200, html: raw, fetchError: null, verifyRendered: true,
    renderJsShell: async () => '<html><body><h1>Real business</h1><a href="tel:+123">Call us</a></body></html>' });
  assert.equal(result.contentSource, 'rendered');
  assert.equal(result.parsed?.h1Count, 1);
  assert.ok(result.parsed?.links.tel.length);
});

test('failed rendering never certifies unseen page content', async () => {
  const result = await resolveHtmlContent({ requestedUrl: 'https://example.com', finalUrl: 'https://example.com', httpStatus: 200, html: '<html><body>Some raw content</body></html>', fetchError: null, verifyRendered: true,
    renderJsShell: async () => { throw new Error('Unavailable'); } });
  assert.equal(result.parsed, null);
  assert.ok(result.auditNotes.some(n => n.code === 'render-failed'));
});

test('preview comparison blocks regressions, missing evidence and publishing', () => {
  const before = { findings: [{ id: 'contact', status: 'pass' }] };
  const after = { findings: [{ id: 'contact', status: 'unknown' }], verification: verification() };
  assert.deepEqual(comparePreviewAudits(before, after).regressions, ['contact']);
  assert.equal(comparePreviewAudits(before, after).automatedChecksPass, false);
  const pass = comparePreviewAudits(before, { ...before, verification: verification() });
  assert.equal(pass.automatedChecksPass, true);
  assert.equal(pass.humanReviewRequired, true);
  assert.equal(pass.productionPublishAllowed, false);
  assert.equal(comparePreviewAudits(before, before).automatedChecksPass, false);
  assert.ok(MANUAL_VERIFICATION_CHECKS.every(c => c.status === 'unknown'));
});

test('sampled navigation distinguishes broken pages, duplicate titles and unreachable pages', async () => {
  const data = verification();
  data.links = ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'].map(url => ({ url, status: null, title: '' }));
  await verifyNavigationLinks(data, async url => {
    if (url.endsWith('/c')) throw new Error('timeout');
    return { statusCode: url.endsWith('/b') ? 404 : 200, text: '<title>Duplicate</title>', contentType: 'text/html' };
  });
  assert.equal(data.checks.find(c => c.id === 'navigation-pages')?.status, 'fail');
  assert.equal(data.checks.find(c => c.id === 'duplicate-titles')?.status, 'warn');
});

test('sampled pages get title, description, H1 and noindex checks naming each problem page', async () => {
  const data = verification();
  data.links = [
    'https://example.com/tours',
    'https://example.com/about',
    'https://example.com/hidden',
  ].map(url => ({ url, status: null, title: '' }));
  const page = (
    statusCode: number,
    text: string,
    headers?: Record<string, string>
  ): SampledNavigationPageResult => ({ statusCode, contentType: 'text/html', text, headers });
  await verifyNavigationLinks(data, async url => {
    if (url.endsWith('/tours')) {
      return page(
        200,
        '<html><head><title>El Nido Island Hopping Tours &amp; Private Boat Charters</title><meta name="description" content="Private island hopping tours in El Nido with licensed boats, certified guides and beachfront pickup included in every charter booking."></head><body><h1>Island Hopping Tours</h1></body></html>',
        {}
      );
    }
    if (url.endsWith('/about')) {
      return page(
        200,
        '<html><head><title>About</title></head><body><h1>Our story</h1><h1>Duplicated headline</h1></body></html>',
        {}
      );
    }
    return page(
      200,
      '<html><head><title>Staging area</title></head><body></body></html>',
      { 'x-robots-tag': 'noindex, follow' }
    );
  });

  const byId = (id: string) => data.checks.find(c => c.id === id);
  assert.equal(byId('navigation-title-length')?.status, 'warn');
  assert.match(byId('navigation-title-length')?.evidence ?? '', /\/about \(5 chars\)/);
  assert.match(byId('navigation-meta-description')?.evidence ?? '', /\/about/);
  assert.equal(byId('navigation-meta-description')?.status, 'fail');
  assert.match(byId('navigation-h1')?.evidence ?? '', /\/about \(2 H1 tags\)/);
  assert.match(byId('navigation-h1')?.evidence ?? '', /\/hidden \(no H1\)/);
  assert.equal(byId('navigation-h1')?.status, 'fail');
  assert.match(byId('navigation-noindex')?.evidence ?? '', /\/hidden/);
  assert.equal(byId('navigation-noindex')?.status, 'fail');
  // The clean page is listed as measured, and link facts were recorded
  assert.equal(data.links[0]?.titleLength, 52);
  assert.equal(data.links[0]?.h1Count, 1);
  assert.equal(data.links[0]?.noindex, false);
});

test('import retains real screenshots and rejects active-content image payloads', () => {
  const shot = { id: 'one', name: 'real.png', dataUrl: 'data:image/png;base64,aGVsbG8=', width: 1280, height: 800 };
  assert.deepEqual(migrateImportedBundle({ screenshots: [shot] }).screenshots, [shot]);
  assert.throws(() => migrateImportedBundle({ screenshots: [{ ...shot, dataUrl: 'data:image/svg+xml,<svg onload="alert(1)"/>' }] }));
  assert.throws(() => migrateImportedBundle({ screenshots: Array(7).fill(shot) }));
});

test('socket DNS lookup rejects private and mixed public/private resolutions', async () => {
  for (const addresses of [[{ address: '127.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '169.254.169.254', family: 4 }]]) {
    const resolver = createPublicLookup(async () => addresses);
    const error = await new Promise<Error>(resolve => (resolver as Function)('rebind.example', {}, (err: Error) => resolve(err)));
    assert.match(error.message, /private or disallowed/);
  }
  const resolver = createPublicLookup(async () => [{ address: '8.8.8.8', family: 4 }]);
  const result = await new Promise((resolve, reject) => (resolver as Function)('public.example', {}, (err: Error, address: string) => err ? reject(err) : resolve(address)));
  assert.equal(result, '8.8.8.8');
});

test('browser and Lighthouse proxy blocks private HTTP, HTTPS tunnels and disallowed ports', async () => {
  const proxy = await startBrowserProxy();
  try {
    const port = Number(new URL(proxy.flags[0].replace('--proxy-server=', '')).port);
    for (const request of ['GET http://169.254.169.254/latest/meta-data/ HTTP/1.1\r\nHost: 169.254.169.254\r\nConnection: close\r\n\r\n', 'CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n', 'CONNECT example.com:22 HTTP/1.1\r\nHost: example.com\r\n\r\n']) {
      const result = await new Promise<string>((resolve, reject) => {
        const socket = net.connect({ host: '127.0.0.1', port }, () => socket.write(request));
        socket.setTimeout(5000, () => { socket.destroy(); reject(new Error('Proxy test timed out')); });
        socket.once('data', chunk => { socket.destroy(); resolve(chunk.toString()); });
        socket.once('error', reject);
      });
      assert.match(result, /403/);
    }
  } finally { await proxy.close(); }
});
