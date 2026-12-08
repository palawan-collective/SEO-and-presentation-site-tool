import React, { useState } from 'react';
import type { AuditResult } from '../audit/types';
import { MANUAL_VERIFICATION_CHECKS } from '../audit/verification';

export function VerificationPanel({ audit, captureToken, captureUrl }: { audit: AuditResult; captureToken: string; captureUrl: string }) {
  const [previewUrl, setPreviewUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ regressions: string[]; resolved: string[]; automatedChecksPass: boolean } | null>(null);
  const [error, setError] = useState('');
  const checks = audit.verification?.checks || MANUAL_VERIFICATION_CHECKS;
  const compare = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError(''); setResult(null);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 240000);
    try {
      const url = new URL(previewUrl);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Enter an HTTP or HTTPS preview URL.');
      const base = (captureUrl || '/api').replace(/\/+$/, '').replace(/\/capture$/, '');
      const response = await fetch(`${base}/verify-preview`, { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${captureToken}` },
        body: JSON.stringify({ url: url.toString(), baseline: audit }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Preview comparison failed.');
      setResult(data.comparison);
    } catch (e) { setError(e instanceof Error ? e.message : 'Preview comparison failed.'); }
    finally { window.clearTimeout(timeout); setBusy(false); }
  };
  return <details className="rounded-xl border border-slate-300 bg-white p-5 dark:border-slate-700 dark:bg-slate-900" open>
    <summary className="cursor-pointer font-semibold">Verification evidence &amp; preview comparison</summary>
    <p className="my-3 text-sm">{audit.verification?.scope || 'This audit predates rendered verification. Run a fresh audit to collect browser evidence.'}</p>
    <p className="text-sm">Content source: {audit.contentSource || 'unknown'} · Checked {audit.auditedAt}. Automated checks do not establish complete security or release readiness.</p>
    <ul className="my-4 space-y-3 text-sm">{checks.map(check => <li key={check.id}>
      <strong>{check.status.toUpperCase()} · {check.label}</strong>
      <p>{check.evidence}</p><small>{check.source} · Confidence: {check.confidence}</small>
    </li>)}</ul>
    {audit.speed && <p className="my-3 text-sm">Lighthouse: accessibility {audit.speed.scores.accessibility ?? 'unknown'}, SEO {audit.speed.scores.seo ?? 'unknown'}, best practices {audit.speed.scores.bestPractices ?? 'unknown'}. These are automated measurements, not a complete accessibility or security assessment.</p>}
    {!!audit.speed?.diagnostics?.length && <details className="my-3"><summary>Measured Lighthouse issues</summary><ul className="space-y-2 text-sm">{audit.speed.diagnostics.map(item => <li key={item.id}><strong>{item.title}</strong><p>{item.description}</p></li>)}</ul></details>}
    <form onSubmit={compare} className="space-y-3 border-t border-slate-300 pt-4 dark:border-slate-700">
      <label className="block text-sm">Preview URL
        <input type="url" required value={previewUrl} onChange={e => setPreviewUrl(e.target.value)} placeholder="https://your-preview.example.com" className="mt-1 block w-full rounded border bg-white p-2 text-slate-900" />
      </label>
      <button disabled={busy} className="rounded bg-teal-700 px-4 py-2 text-white disabled:opacity-50">{busy ? 'Comparing preview…' : 'Compare preview with this audit'}</button>
      <p className="text-sm">Comparison makes no code, hosting or database changes. Review the actual preview and confirm its code and data environment before publishing.</p>
      {error && <p role="alert" className="text-rose-600">{error}</p>}
      {result && <div role="status" className="text-sm"><strong>{result.automatedChecksPass ? 'Automated comparison passed; human review still required.' : 'Comparison needs review.'}</strong>
        <p>Resolved: {result.resolved.join(', ') || 'none'}.</p><p>Regressions: {result.regressions.join(', ') || 'none detected'}.</p>
      </div>}
    </form>
  </details>;
}
