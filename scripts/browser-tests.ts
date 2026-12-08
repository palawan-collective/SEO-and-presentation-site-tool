import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from '../serverAudit';
import { inspectRenderedPage } from '../serverVerification';

test('real browser detects labels, fragments and mobile overflow without submitting forms', { timeout: 30000 }, async () => {
  const executablePath = resolveChromiumExecutable();
  assert.ok(executablePath, 'Install Chromium before running browser tests');
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<html><body><h1>Fixture</h1><div style="width:1500px">Wide content</div><input><button></button><a href="#missing">Jump</a><form onsubmit="throw new Error(\'Must not submit\')"><label>Name<input name="name"></label></form></body></html>');
    const evidence = await inspectRenderedPage(page, 0);
    assert.equal(evidence.checks.find(c => c.id === 'visible-labels')?.status, 'warn');
    assert.equal(evidence.checks.find(c => c.id === 'control-names')?.status, 'warn');
    assert.equal(evidence.checks.find(c => c.id === 'fragment-links')?.status, 'warn');
    assert.equal(evidence.checks.find(c => c.id === 'responsive-overflow')?.status, 'warn');
    assert.equal(evidence.viewports.length, 2);
    assert.equal(evidence.checks.find(c => c.id === 'manual-journeys')?.status, 'unknown');
    assert.equal(evidence.checks.find(c => c.id === 'runtime-errors')?.status, 'pass');
  } finally { await browser.close(); }
});
