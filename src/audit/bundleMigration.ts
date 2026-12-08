import {
  AiMentionCheckResultSchema,
  AuditAssumptionsSchema,
  AuditResultSchema,
  ManualFootprintSchema,
  ProspectEntrySchema,
  ScorecardSchema,
  SiteAnalysisReportSchema,
  createDefaultAssumptions,
  createEmptyManualFootprint,
} from './types';
import {
  CURRENT_BUNDLE_SCHEMA_VERSION,
  FullProjectBundle,
  ScreenshotAssetSchema,
  createWalkthroughSchema,
} from '../types/tour';
import {z} from 'zod';

export function migrateImportedBundle(raw: unknown): Partial<FullProjectBundle> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Imported JSON is not an object.');
  }

  const record = raw as Record<string, unknown>;
  const project = record.project === undefined ? undefined : z.object({
    clientName:z.string().max(300),businessType:z.string().max(300),brief:z.string().max(30000),brandColor:z.string().regex(/^#[a-fA-F0-9]{6}$/),
    logoDataUrl:z.string().max(8000000).nullable().optional().default(null),websiteUrl:z.string().max(2048).optional(),currency:z.enum(['PHP','USD','EUR']).optional(),
  }).parse(record.project);
  let screenshots: FullProjectBundle['screenshots'];
  if (record.screenshots !== undefined) {
    if (!Array.isArray(record.screenshots) || record.screenshots.length > 6) throw new Error('Imported project must contain at most six screenshots.');
    screenshots = record.screenshots.map(item => ScreenshotAssetSchema.parse(item));
  }
  const legacyPlaceholder=record.audit&&record.walkthrough&&typeof record.walkthrough==='object'&&Array.isArray((record.walkthrough as any).scenes)&&(record.walkthrough as any).scenes.length===0;
  const walkthrough=record.walkthrough&&!legacyPlaceholder ? createWalkthroughSchema(Math.max(0,(screenshots?.length||6)-1)).parse(record.walkthrough) : undefined;

  const rawAudit = record.audit ? AuditResultSchema.safeParse(record.audit) : null;
  const rawManual = record.manualFootprint
    ? ManualFootprintSchema.safeParse(record.manualFootprint)
    : null;
  const rawAssumptions = record.assumptions
    ? AuditAssumptionsSchema.safeParse(record.assumptions)
    : null;
  const rawScorecard = record.scorecard ? ScorecardSchema.safeParse(record.scorecard) : null;
  const rawMentionCheck = record.aiMentionCheck
    ? AiMentionCheckResultSchema.safeParse(record.aiMentionCheck)
    : null;
  const rawAnalysisReport = record.siteAnalysisReport
    ? SiteAnalysisReportSchema.safeParse(record.siteAnalysisReport)
    : null;

  let prospects = undefined;
  if (Array.isArray(record.prospects)) {
    prospects = record.prospects
      .map((entry) => ProspectEntrySchema.safeParse(entry))
      .filter((res) => res.success)
      .map((res) => res.data);
  }

  return {
    activeStep: [1,2,3,4].includes(Number(record.activeStep)) ? Number(record.activeStep) as 1|2|3|4 : undefined,
    screenshots,
    schemaVersion:
      typeof record.schemaVersion === 'string'
        ? record.schemaVersion
        : CURRENT_BUNDLE_SCHEMA_VERSION,
    exportedAt:
      typeof record.exportedAt === 'string' ? record.exportedAt : new Date().toISOString(),
    project,
    pageFacts: (record.pageFacts as FullProjectBundle['pageFacts']) ?? null,
    aiSearchLayer: record.aiSearchLayer as FullProjectBundle['aiSearchLayer'] | undefined,
    walkthrough,
    footprint: record.footprint as FullProjectBundle['footprint'] | undefined,
    pricingTiers: record.pricingTiers as FullProjectBundle['pricingTiers'] | undefined,
    audit: rawAudit?.success ? rawAudit.data : null,
    manualFootprint: rawManual?.success ? rawManual.data : createEmptyManualFootprint(),
    assumptions: rawAssumptions?.success ? rawAssumptions.data : createDefaultAssumptions(),
    scorecard: rawScorecard?.success ? rawScorecard.data : null,
    prospects,
    aiMentionCheck: rawMentionCheck?.success ? rawMentionCheck.data : null,
    siteAnalysisReport: rawAnalysisReport?.success ? rawAnalysisReport.data : null,
  };
}
