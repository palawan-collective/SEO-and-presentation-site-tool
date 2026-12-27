import { z } from 'zod';
import { SiteVerificationSchema } from './verification';

/**
 * Portable Audit & Scorecard JSON contracts for TourForge Lite.
 * Designed with zero browser/AI SDK dependencies so scoring & schema checks
 * run identically on client, server, and external agents.
 */

export const FindingStatusSchema = z.enum(['pass', 'warn', 'fail', 'unknown']);
export type FindingStatus = z.infer<typeof FindingStatusSchema>;

export const AuditCategoryIdSchema = z.enum([
  'gbp',
  'seo',
  'contact',
  'speed',
  'social',
  'security',
]);
export type AuditCategoryId = z.infer<typeof AuditCategoryIdSchema>;

export interface CategoryDefinition {
  id: AuditCategoryId;
  label: string;
  weight: number;
}

export const AUDIT_CATEGORIES: CategoryDefinition[] = [
  { id: 'gbp', label: 'Business Profile (GBP) & Reviews', weight: 25 },
  { id: 'seo', label: 'On-page SEO & Structured Data', weight: 20 },
  { id: 'contact', label: 'Contact & Conversion', weight: 20 },
  { id: 'speed', label: 'Speed & Mobile', weight: 15 },
  { id: 'social', label: 'Social & Listings Consistency', weight: 10 },
  { id: 'security', label: 'Passive Security & Headers', weight: 10 },
];

export const SecuritySeveritySchema = z.enum(['high', 'medium', 'low', 'info']);
export type SecuritySeverity = z.infer<typeof SecuritySeveritySchema>;

export const AuditFindingSchema = z.object({
  id: z.string().min(1),
  category: AuditCategoryIdSchema,
  label: z.string().min(1),
  status: FindingStatusSchema,
  evidence: z.string(),
  fix: z.string(),
  businessImpact: z.string(),
  weight: z.number().min(1).max(5),
  severity: SecuritySeveritySchema.optional(),
});
export type AuditFinding = z.infer<typeof AuditFindingSchema>;

export const SecurityFindingSchema = AuditFindingSchema.extend({
  category: z.literal('security'),
  severity: SecuritySeveritySchema,
});
export type SecurityFinding = z.infer<typeof SecurityFindingSchema>;

export const SpeedOpportunitySchema = z.object({
  id: z.string(),
  title: z.string(),
  savingsText: z.string(),
});
export type SpeedOpportunity = z.infer<typeof SpeedOpportunitySchema>;

export const SpeedMetricsSchema = z.object({
  diagnostics: z.array(z.object({ id: z.string(), title: z.string(), description: z.string(), score: z.number() })).optional(),
  scores: z.object({
    performance: z.number().nullable(),
    seo: z.number().nullable(),
    accessibility: z.number().nullable(),
    bestPractices: z.number().nullable(),
  }),
  fcpMs: z.number().nullable(),
  lcpMs: z.number().nullable(),
  cls: z.number().nullable(),
  tbtMs: z.number().nullable(),
  speedIndexMs: z.number().nullable(),
  totalByteWeight: z.number().nullable(),
  opportunities: z.array(SpeedOpportunitySchema),
});
export type SpeedMetrics = z.infer<typeof SpeedMetricsSchema>;

export const ParsedLinksSchema = z.object({
  tel: z.array(z.string()),
  mailto: z.array(z.string()),
  whatsapp: z.array(z.string()),
  messenger: z.array(z.string()),
  viber: z.array(z.string()),
  facebook: z.array(z.string()),
  instagram: z.array(z.string()),
  tiktok: z.array(z.string()),
  tripadvisor: z.array(z.string()),
  bookingCom: z.array(z.string()),
  agoda: z.array(z.string()),
  airbnb: z.array(z.string()),
  mapLinks: z.array(z.string()),
  // Book-direct classification (resolved absolute URLs where the page URL is
  // known; .default keeps older stored bundles parseable).
  onSiteBooking: z.array(z.string()).default([]),
  bookingEngines: z.array(z.string()).default([]),
  bookingEngineWidgets: z.array(z.string()).default([]),
  otaBooking: z.array(z.string()).default([]),
  otaReview: z.array(z.string()).default([]),
  reservationForms: z.array(z.string()).default([]),
  otherBooking: z.array(z.string()).default([]),
});
export type ParsedLinks = z.infer<typeof ParsedLinksSchema>;

export const JsonLdEntityDetailsSchema = z.object({
  hasAddress: z.boolean(),
  hasTelephone: z.boolean(),
  hasOpeningHours: z.boolean(),
  hasPriceRange: z.boolean(),
  hasSameAs: z.boolean(),
  hasFaqPage: z.boolean(),
  hasGeo: z.boolean(),
});
export type JsonLdEntityDetails = z.infer<typeof JsonLdEntityDetailsSchema>;

export const ParsedHtmlFactsSchema = z.object({
  title: z.string(),
  titleLength: z.number(),
  metaDescription: z.string(),
  metaDescriptionLength: z.number(),
  canonical: z.string().nullable(),
  viewport: z.string().nullable(),
  htmlLang: z.string().nullable(),
  h1Count: z.number(),
  h2Count: z.number(),
  headings: z.array(z.string()),
  ogSiteName: z.string().nullable().optional().default(null),
  ogTitle: z.string().nullable(),
  ogDescription: z.string().nullable(),
  ogImage: z.string().nullable(),
  metaRobots: z.string().nullable().optional().default(null),
  noindex: z.boolean().optional().default(false),
  imagesTotal: z.number(),
  imagesMissingAlt: z.number(),
  jsonLdTypes: z.array(z.string()),
  jsonLdInvalidCount: z.number(),
  jsonLdDetails: JsonLdEntityDetailsSchema.optional(),
  links: ParsedLinksSchema,
  formCount: z.number(),
  // Book-direct form detection (forms whose action or fields indicate a stay booking).
  bookingFormCount: z.number().default(0),
  bookingFormActions: z.array(z.string()).default([]),
  // Newsletter / mailing-list signup forms — excluded from enquiry-form signals.
  newsletterFormCount: z.number().default(0),
  ctaTexts: z.array(z.string()),
});
export type ParsedHtmlFacts = z.infer<typeof ParsedHtmlFactsSchema>;

export const AiBotAccessStatusSchema = z.enum(['allowed', 'blocked', 'unknown']);
export type AiBotAccessStatus = z.infer<typeof AiBotAccessStatusSchema>;

export const AiBotPermissionSchema = z.object({
  bot: z.string(),
  label: z.string(),
  status: AiBotAccessStatusSchema,
});
export type AiBotPermission = z.infer<typeof AiBotPermissionSchema>;

export const AiReadinessSchema = z.object({
  robotsChecked: z.boolean().nullable(),
  botAccess: z.array(AiBotPermissionSchema),
  llmsTxt: z.object({
    exists: z.boolean().nullable(),
    url: z.string().nullable().optional(),
    bytes: z.number().nullable().optional(),
    preview: z.string().nullable().optional(),
    reason: z.string().optional(),
  }),
  entityCompleteness: z.object({
    hasBusinessType: z.boolean(),
    hasAddress: z.boolean(),
    hasTelephone: z.boolean(),
    hasOpeningHours: z.boolean(),
    hasPriceRange: z.boolean(),
    hasSameAs: z.boolean(),
    hasFaqPage: z.boolean(),
    hasGeo: z.boolean(),
  }),
});
export type AiReadinessResult = z.infer<typeof AiReadinessSchema>;

export const AuditNoteSchema = z.object({
  code: z.string(),
  message: z.string(),
});
export type AuditNote = z.infer<typeof AuditNoteSchema>;

export const ContentSourceSchema = z.enum(['raw', 'rendered', 'blocked']);
export type ContentSource = z.infer<typeof ContentSourceSchema>;

export const PassiveSecurityHeaderCheckSchema = z.object({
  header: z.string(),
  present: z.boolean(),
  status: FindingStatusSchema,
  valuePreview: z.string().nullable(),
  detail: z.string(),
});
export type PassiveSecurityHeaderCheck = z.infer<typeof PassiveSecurityHeaderCheckSchema>;

export const ThirdPartyScriptItemSchema = z.object({
  src: z.string(),
  host: z.string(),
  library: z.string().nullable(),
  version: z.string().nullable(),
  hasSri: z.boolean(),
});
export type ThirdPartyScriptItem = z.infer<typeof ThirdPartyScriptItemSchema>;

export const PassiveSecurityAuditSchema = z.object({
  checkedAt: z.string(),
  headersChecked: z.boolean(),
  tls: z.object({
    isHttps: z.boolean().nullable(),
    protocol: z.string().nullable().optional(),
    certificateValid: z.boolean().nullable().optional(),
    validTo: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    hstsEnabled: z.boolean(),
    hstsMaxAge: z.number().nullable(),
  }),
  headerChecks: z.array(PassiveSecurityHeaderCheckSchema),
  mixedContent: z.object({
    activeUrls: z.array(z.string()),
    passiveUrls: z.array(z.string()),
    count: z.number(),
  }),
  cookies: z.object({
    total: z.number(),
    missingSecure: z.array(z.string()),
    missingHttpOnly: z.array(z.string()),
    missingSameSite: z.array(z.string()),
    weakSameSite: z.array(z.string()),
  }),
  secrets: z.object({
    count: z.number(),
    findings: z.array(
      z.object({
        type: z.string(),
        previewRedacted: z.string(),
      })
    ),
  }),
  exposureHints: z.object({
    count: z.number(),
    hints: z.array(z.string()),
  }),
  sourceMaps: z.object({
    count: z.number(),
    urls: z.array(z.string()),
  }),
  thirdPartyScripts: z.array(ThirdPartyScriptItemSchema),
  forms: z.object({
    totalForms: z.number(),
    postFormsWithoutCsrfHint: z.number(),
    sensitiveInputsWithoutAutocompleteOff: z.number(),
  }),
  findings: z.array(SecurityFindingSchema),
  highSeverityCount: z.number(),
  badgeEligible: z.boolean(),
});
export type PassiveSecurityAudit = z.infer<typeof PassiveSecurityAuditSchema>;

export const AuditResultSchema = z.object({
  verification: SiteVerificationSchema.optional(),
  schemaVersion: z.string().default('1.0'),
  requestedUrl: z.string(),
  finalUrl: z.string().nullable(),
  auditedAt: z.string(),
  httpStatus: z.number().nullable(),
  ttfbMs: z.number().nullable(),
  ttfbSamplesMs: z.array(z.number()).optional(),
  htmlBytes: z.number().nullable(),
  isHttps: z.boolean().nullable(),
  fetchError: z.string().nullable(),
  contentSource: ContentSourceSchema.optional(),
  auditNotes: z.array(AuditNoteSchema).optional(),
  redirectedFromHost: z.string().optional(),
  aiReadiness: AiReadinessSchema.optional(),
  security: PassiveSecurityAuditSchema.optional(),
  parsed: ParsedHtmlFactsSchema.nullable(),
  robotsTxt: z.object({
    exists: z.boolean().nullable(),
    allowsIndexing: z.boolean().nullable(),
    reason: z.string().optional(),
  }),
  sitemapXml: z.object({
    exists: z.boolean().nullable(),
    reason: z.string().optional(),
    url: z.string().optional(),
  }),
  speed: SpeedMetricsSchema.nullable(),
  speedReason: z.string().nullable(),
  findings: z.array(AuditFindingSchema),
});
export type AuditResult = z.infer<typeof AuditResultSchema>;

export const TriStateSchema = z.enum(['yes', 'no', 'unknown']);
export type TriState = z.infer<typeof TriStateSchema>;

export const ListingRowSchema = z.object({
  id: z.string(),
  platform: z.string(),
  listed: TriStateSchema.default('unknown'),
  url: z.string().default(''),
  seenName: z.string().default(''),
  seenAddress: z.string().default(''),
  seenPhone: z.string().default(''),
});
export type ListingRow = z.infer<typeof ListingRowSchema>;

export const CompetitorBenchmarkRowSchema = z.object({
  id: z.string(),
  name: z.string().default(''),
  category: z.string().default(''),
  reviewCount: z.number().nullable().default(null),
  averageRating: z.number().nullable().default(null),
  photoCount: z.number().nullable().default(null),
  postsLast90Days: z.number().nullable().default(null),
});
export type CompetitorBenchmarkRow = z.infer<typeof CompetitorBenchmarkRowSchema>;

export const ManualFootprintSchema = z.object({
  nap: z
    .object({
      businessName: z.string().default(''),
      fullAddress: z.string().default(''),
      phone: z.string().default(''),
    })
    .default({ businessName: '', fullAddress: '', phone: '' }),
  gbp: z
    .object({
      claimed: TriStateSchema.default('unknown'),
      primaryCategorySet: TriStateSchema.default('unknown'),
      hoursListed: TriStateSchema.default('unknown'),
      photoCount: z.number().nullable().default(null),
      postsLast90Days: z.number().nullable().default(null),
      reviewCount: z.number().nullable().default(null),
      averageRating: z.number().nullable().default(null),
      ownerReplies: z.enum(['none', 'some', 'most', 'unknown']).default('unknown'),
      qaAnswered: TriStateSchema.default('unknown'),
      bookingOrMenuLinkSet: TriStateSchema.default('unknown'),
    })
    .default({
      claimed: 'unknown',
      primaryCategorySet: 'unknown',
      hoursListed: 'unknown',
      photoCount: null,
      postsLast90Days: null,
      reviewCount: null,
      averageRating: null,
      ownerReplies: 'unknown',
      qaAnswered: 'unknown',
      bookingOrMenuLinkSet: 'unknown',
    }),
  facebook: z
    .object({
      exists: TriStateSchema.default('unknown'),
      url: z.string().default(''),
      lastPostDate: z.string().default(''),
      followers: z.number().nullable().default(null),
      messengerRepliesWithinDay: TriStateSchema.default('unknown'),
    })
    .default({
      exists: 'unknown',
      url: '',
      lastPostDate: '',
      followers: null,
      messengerRepliesWithinDay: 'unknown',
    }),
  instagram: z
    .object({
      exists: TriStateSchema.default('unknown'),
      url: z.string().default(''),
      lastPostDate: z.string().default(''),
      followers: z.number().nullable().default(null),
    })
    .default({
      exists: 'unknown',
      url: '',
      lastPostDate: '',
      followers: null,
    }),
  listings: z.array(ListingRowSchema).default([]),
  competitors: z.array(CompetitorBenchmarkRowSchema).optional().default([]),
  openingHoursText: z.string().optional().default(''),
  priceRange: z.string().optional().default(''),
});
export type ManualFootprint = z.infer<typeof ManualFootprintSchema>;

export const DEFAULT_LISTING_PLATFORMS = [
  { id: 'listing-gbp-hotels', platform: 'GBP Hotels' },
  { id: 'listing-booking', platform: 'Booking.com' },
  { id: 'listing-agoda', platform: 'Agoda' },
  { id: 'listing-tripadvisor', platform: 'TripAdvisor' },
  { id: 'listing-airbnb', platform: 'Airbnb' },
  { id: 'listing-klook', platform: 'Klook / GetYourGuide' },
  { id: 'listing-custom', platform: 'Custom Directory' },
];

export function createEmptyManualFootprint(): ManualFootprint {
  return {
    nap: { businessName: '', fullAddress: '', phone: '' },
    gbp: {
      claimed: 'unknown',
      primaryCategorySet: 'unknown',
      hoursListed: 'unknown',
      photoCount: null,
      postsLast90Days: null,
      reviewCount: null,
      averageRating: null,
      ownerReplies: 'unknown',
      qaAnswered: 'unknown',
      bookingOrMenuLinkSet: 'unknown',
    },
    facebook: {
      exists: 'unknown',
      url: '',
      lastPostDate: '',
      followers: null,
      messengerRepliesWithinDay: 'unknown',
    },
    instagram: {
      exists: 'unknown',
      url: '',
      lastPostDate: '',
      followers: null,
    },
    listings: DEFAULT_LISTING_PLATFORMS.map((item) => ({
      id: item.id,
      platform: item.platform,
      listed: 'unknown',
      url: '',
      seenName: '',
      seenAddress: '',
      seenPhone: '',
    })),
    competitors: [],
    openingHoursText: '',
    priceRange: '',
  };
}

export const AuditAssumptionsSchema = z.object({
  auditProfile: z.enum(['business', 'internal-tool', 'api']).optional(),
  currency: z.enum(['PHP', 'USD', 'EUR']).optional().default('PHP'),
  monthlyVisitors: z.number().nullable().default(null),
  inquiryRatePct: z.number().min(0).max(100).default(2),
  avgBookingValuePhp: z.number().nullable().default(null),
  slowLoadLossPct: z.number().min(0).max(100).nullable().default(null),
  missingContactLossPct: z.number().min(0).max(100).nullable().default(null),
  lowReviewTrustLossPct: z.number().min(0).max(100).nullable().default(null),
});
export type AuditAssumptions = z.infer<typeof AuditAssumptionsSchema>;

export function createDefaultAssumptions(): AuditAssumptions {
  return {
    auditProfile: 'business',
    currency: 'PHP',
    monthlyVisitors: null,
    inquiryRatePct: 2,
    avgBookingValuePhp: null,
    slowLoadLossPct: null,
    missingContactLossPct: null,
    lowReviewTrustLossPct: null,
  };
}

export type RagBand = 'green' | 'amber' | 'red' | 'unknown';
export type LetterGrade = 'A' | 'B' | 'C' | 'D' | 'F' | 'N/A';

export const CategoryScoreSchema = z.object({
  id: AuditCategoryIdSchema,
  label: z.string(),
  baseWeight: z.number(),
  effectiveWeight: z.number(),
  score: z.number().nullable(),
  rag: z.enum(['green', 'amber', 'red', 'unknown']),
  knownCount: z.number(),
  totalCount: z.number(),
  insufficientData: z.boolean().optional().default(false),
});
export type CategoryScore = z.infer<typeof CategoryScoreSchema>;

export const IgnoredLeadsEstimateSchema = z.object({
  visible: z.boolean(),
  currency: z.enum(['PHP', 'USD', 'EUR']).optional().default('PHP'),
  monthlyVisitors: z.number().nullable(),
  inquiryRatePct: z.number(),
  avgBookingValuePhp: z.number().nullable(),
  effectiveLossPct: z.number(),
  breakdownPct: z.object({
    slowLoad: z.number(),
    missingContact: z.number(),
    lowReviewTrust: z.number(),
  }),
  ratesSource: z
    .object({
      slowLoad: z.enum(['default', 'custom']),
      missingContact: z.enum(['default', 'custom']),
      lowReviewTrust: z.enum(['default', 'custom']),
    })
    .optional(),
  inquiriesLostLow: z.number(),
  inquiriesLostHigh: z.number(),
  revenueLostPhpLow: z.number().nullable(),
  revenueLostPhpHigh: z.number().nullable(),
  disclaimer: z.string(),
});
export type IgnoredLeadsEstimate = z.infer<typeof IgnoredLeadsEstimateSchema>;

export type SecurityScore = CategoryScore;

export const ScorecardSchema = z.object({
  auditProfile: z.enum(['business', 'internal-tool', 'api']).optional(),
  overallScore: z.number().nullable(),
  grade: z.enum(['A', 'B', 'C', 'D', 'F', 'N/A']),
  rag: z.enum(['green', 'amber', 'red', 'unknown']),
  dataCompletenessPct: z.number(),
  isProvisional: z.boolean().optional().default(false),
  reviewsChecked: z.boolean().optional().default(true),
  knownChecks: z.number(),
  totalChecks: z.number(),
  categories: z.array(CategoryScoreSchema),
  securityScore: CategoryScoreSchema.nullable().optional(),
  fixFirst: z.array(AuditFindingSchema),
  allFindings: z.array(AuditFindingSchema),
  ignoredLeads: IgnoredLeadsEstimateSchema,
});
export type Scorecard = z.infer<typeof ScorecardSchema>;

export const ProspectEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  overallScore: z.number().nullable(),
  grade: z.enum(['A', 'B', 'C', 'D', 'F', 'N/A']),
  rag: z.enum(['green', 'amber', 'red', 'unknown']),
  topFailingFindings: z.array(z.string()),
  auditedAt: z.string(),
  audit: AuditResultSchema.nullable(),
  scorecard: ScorecardSchema.nullable(),
});
export type ProspectEntry = z.infer<typeof ProspectEntrySchema>;

export const AiMentionCheckItemSchema = z.object({
  query: z.string(),
  clientMentioned: z.boolean(),
  citedDomain: z.boolean(),
  competitorsMentioned: z.array(z.string()).default([]),
  summary: z.string(),
});
export type AiMentionCheckItem = z.infer<typeof AiMentionCheckItemSchema>;

export const AiMentionCheckResultSchema = z.object({
  checkedAt: z.string(),
  modelId: z.string(),
  searchCapable: z.boolean(),
  searchCaveat: z.string(),
  overallVisibility: z.enum(['visible', 'partial', 'not-mentioned']),
  results: z.array(AiMentionCheckItemSchema),
});
export type AiMentionCheckResult = z.infer<typeof AiMentionCheckResultSchema>;

export const SiteAnalysisReportSchema = z.object({
  generatedAt: z.string(),
  modelId: z.string(),
  providerLabel: z.string(),
  executiveSummary: z.string(),
  biggestRevenueLeaks: z.array(z.string()).min(1),
  aiVisibilityVerdict: z.string(),
  gbpActionSummary: z.string(),
  quickWins30Days: z.array(z.string()).min(1),
  strategic90Days: z.array(z.string()).min(1),
  clientPitchAngle: z.string(),
  needsReview: z.boolean().optional(),
});
export type SiteAnalysisReport = z.infer<typeof SiteAnalysisReportSchema>;
