import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';

test('production API authenticates before parsing and rejects unsafe requests', { timeout: 30000 }, async t => {
  const token = randomBytes(32).toString('hex');
  const port = await new Promise<number>(resolve => {
    const listener = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (listener.address() as net.AddressInfo).port; listener.close(() => resolve(port));
    });
  });
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], { env: { ...process.env, TOURFORGE_ACCESS_MODE:'token', NODE_ENV: 'production', PORT: String(port), CAPTURE_TOKEN: token, OLLAMA_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill('SIGTERM'); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Test API did not become ready.')), 15000);
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; if (output.includes('server listening')) { clearTimeout(timer); resolve(); } });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Test API stopped before startup.')); });
    child.once('error', reject);
  });
  const base = `http://127.0.0.1:${port}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-powered-by'), null);
  assert.ok(health.headers.get('content-security-policy'));
  assert.equal((await health.json()).chromium, undefined);
  for (const endpoint of ['audit', 'capture', 'relay', 'verify-preview', 'ollama/chat']) {
    const result = await fetch(base + '/api/' + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid-json' });
    assert.equal(result.status, 401, `${endpoint} must authenticate before body parsing`);
  }
  assert.equal((await fetch(base + '/api/readiness')).status, 401);
  const readiness = await fetch(base + '/api/readiness', { headers });
  assert.ok([200, 503].includes(readiness.status));
  const ready = await readiness.json();
  assert.equal(ready.authenticated, true);
  assert.ok(ready.buildId);
  assert.ok(ready.capabilities.includes('preview-comparison'));
  for (const endpoint of ['audit', 'capture']) {
    const bad = await fetch(base + '/api/' + endpoint, { method: 'POST', headers, body: '{invalid-json' });
    assert.equal(bad.status, 400);
    const unsafe = await fetch(base + '/api/' + endpoint, { method: 'POST', headers, body: JSON.stringify({ url: 'http://127.0.0.1/' }) });
    assert.ok([400, 403].includes(unsafe.status), `${endpoint} must block private targets`);
  }
  assert.equal((await fetch(base + '/api/verify-preview', { method: 'POST', headers, body: '{}' })).status, 400);
  assert.equal((await fetch(base + '/api/relay', { method: 'POST', headers, body: JSON.stringify({ url: 'https://evil.example/steal' }) })).status, 403);
  const large = await fetch(base + '/api/capture', { method: 'POST', headers, body: JSON.stringify({ url: 'x'.repeat(70000) }) });
  assert.equal(large.status, 413);
  assert.equal((await fetch(base + '/api/not-a-real-endpoint', { headers })).status, 404);
});
