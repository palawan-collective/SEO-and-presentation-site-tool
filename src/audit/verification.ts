import { z } from 'zod';

export const VerificationCheckSchema = z.object({
  id: z.string(), label: z.string(), status: z.enum(['pass', 'warn', 'fail', 'unknown']),
  evidence: z.string(), source: z.string(), confidence: z.enum(['high', 'medium', 'manual']),
});
export type VerificationCheck = z.infer<typeof VerificationCheckSchema>;
export const SampledBookDirectFactsSchema = z.object({
  directPages: z.array(z.string()),
  bookingFormActions: z.array(z.string()),
  engines: z.array(z.object({ name: z.string(), url: z.string() })),
  otaBooking: z.array(z.object({ name: z.string(), url: z.string() })),
  otaReview: z.array(z.object({ name: z.string(), url: z.string() })),
  reservationForms: z.array(z.string()),
  otherBooking: z.array(z.string()),
  enquiry: z.array(z.string()),
  lodging: z.boolean(),
});
export type SampledBookDirectFacts = z.infer<typeof SampledBookDirectFactsSchema>;

export const SiteVerificationSchema = z.object({
  checkedAt: z.string(), finalUrl: z.string(),
  viewports: z.array(z.object({ width: z.number(), height: z.number(), horizontalOverflow: z.boolean() })),
  checks: z.array(VerificationCheckSchema),
  links: z.array(z.object({
    url: z.string(), status: z.number().nullable(), title: z.string(), error: z.string().optional(),
    titleLength: z.number().nullable().optional(),
    metaDescriptionLength: z.number().nullable().optional(),
    h1Count: z.number().nullable().optional(),
    noindex: z.boolean().nullable().optional(),
    // Book-direct facts captured from the already-fetched page HTML (no extra crawling).
    bookDirect: SampledBookDirectFactsSchema.optional(),
  })),
  scope: z.string(),
});
export type SiteVerification = z.infer<typeof SiteVerificationSchema>;

export const MANUAL_VERIFICATION_CHECKS: VerificationCheck[] = [
  { id: 'manual-journeys', label: 'Forms, bookings and critical user journeys', status: 'unknown', evidence: 'A person must complete the important journeys in the preview. Forms are never submitted by this audit.', source: 'Human preview review required', confidence: 'manual' },
  { id: 'manual-access-control', label: 'Login, roles and database permissions', status: 'unknown', evidence: 'Requires authorized test accounts, role checks and backend policy review. Public-page checks cannot establish these protections.', source: 'Authenticated and backend review required', confidence: 'manual' },
  { id: 'manual-dependencies', label: 'Dependencies and exposed configuration', status: 'unknown', evidence: 'Run dependency checks and review secrets and environment configuration in the source repository. A public URL cannot prove repository safety.', source: 'Repository review required', confidence: 'manual' },
  { id: 'manual-deployment', label: 'Deployment and data identity', status: 'unknown', evidence: 'Confirm repository commit, hosting project, domain routing, database environment and migration version before release. Code rollback does not roll back data.', source: 'Release review required', confidence: 'manual' },
];

export function comparePreviewAudits(before: { findings: Array<{ id: string; status: string }> }, after: { findings: Array<{ id: string; status: string }>; fetchError?: string | null; contentSource?: string; speed?: unknown; auditNotes?: Array<{ code: string }>; verification?: SiteVerification }) {
  const regressions = after.findings.filter(f => {
    const previous = before.findings.find(b => b.id === f.id);
    if (!previous || previous.status === 'unknown') return false;
    if (f.status === 'unknown') return true;
    const rank: Record<string, number> = { pass: 0, warn: 1, fail: 2 };
    return rank[f.status] > rank[previous.status];
  }).map(f => f.id);
  const resolved = after.findings.filter(f => f.status === 'pass' && before.findings.some(b => b.id === f.id && ['fail', 'warn'].includes(b.status))).map(f => f.id);
  const incomplete = !!after.fetchError || after.contentSource === 'blocked' || after.speed === null || !after.verification ||
    after.auditNotes?.some(n => ['timeout', 'render-failed', 'soft-404'].includes(n.code)) ||
    after.verification.checks.some(c => c.confidence !== 'manual' && c.status === 'unknown');
  return { regressions, resolved, automatedChecksPass: !incomplete && regressions.length === 0 &&
    !after.verification?.checks.some(c => c.status === 'fail'),
    humanReviewRequired: true, productionPublishAllowed: false,
    reason: 'This is comparison evidence, not release authorization. Verify the preview, deployment identity and data environment before publishing.' };
}
