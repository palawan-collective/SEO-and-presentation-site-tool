import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  AuditResultSchema,
  AUDIT_CATEGORIES,
  createDefaultAssumptions,
  createEmptyManualFootprint,
  AuditFinding,
  AuditResult,
} from './types';
import {
  addressTokenOverlap,
  compareListingNap,
  evaluateNapConsistency,
  manualFootprintToFindings,
  normalizeBusinessName,
  normalizePhone,
} from './nap';
import {
  buildAutomatedFindings,
  cleanTitleToBrandName,
  deriveClientName,
  evaluateHostSwitch,
  inspectHtmlContent,
  parseHtmlWithCheerio,
} from './htmlFindings';
import {
  AuditJobSkippedError,
  MAX_AUDIT_PENDING,
  appendSampledPageEvidence,
  enqueueAudit,
  executeFullSiteAudit,
  isTlsCertificateError,
  parseRobotsAllowsIndexing,
  resolveHtmlContentAndFindings,
  summarizeSampledPageProblems,
} from '../../serverAudit';
import {
  buildOutreachSummary,
  computeIgnoredLeadsEstimate,
  computeScorecard,
  getLetterGrade,
  getRagBand,
} from './scorecard';
import { buildBookDirectFinding, collectBookDirectFacts } from './bookDirect';
import { buildValidatedJsonLd, selectJsonLdBusinessType } from './jsonLd';
import { migrateImportedBundle } from './bundleMigration';
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_PRICING_TIERS,
  WalkthroughData,
  buildDefaultAISearchLayer,
  buildDefaultPricingTiers,
  convertPricingTiersCurrency,
  createWalkthroughSchema,
} from '../types/tour';
import {
  generateWalkthrough,
  getEffectiveAnalysisModel,
  isOllamaBaseUrl,
  runAiBrandMentionCheck,
  runSiteAnalysisAgent,
  validateNumbersGrounded,
} from '../lib/aiClient';
import {
  buildAiReadinessSummary,
  parseRobotsAiBots,
} from './aiReadiness';
import {
  buildGbpActionPlaybook,
  computeGbpCompetitorBenchmark,
} from './gbpPlaybook';
import {
  SlidingWindowRateLimiter,
  SsrfBlockedError,
  isBearerTokenValid,
  isPrivateOrBlockedIp,
  parseAllowedRelayHosts,
  resolveServerOllamaOrigin,
  sanitizePlaywrightNavigationError,
  validatePublicTargetUrl,
  validateRelayUrlBeforeDns,
} from '../../serverShared';
import {
  buildAgentMarkdownReport,
  buildAgentOutputBundle,
  buildGeneratedRepoAssets,
  buildGitHubIssueBody,
  buildRepoChangeChecklist,
  buildSecurityHeaderSnippets,
} from './githubReport';
import {
  analyzePassiveSecurity,
  buildSecurityBadgeSnippet,
  buildSecurityBadgeSvg,
} from './securityFindings';
import {
  ALLOWLISTED_FIX_PATHS,
  applyMetadataPlaceholders,
  buildApplyPlan,
  isAllowlistedFixPath,
  mergeNetlifyHeaders,
  mergeNextConfigJs,
  mergeNginxConf,
  mergeRobotsTxt,
  mergeVercelJsonConfig,
  redactSecretsFromText,
} from '../fix/plan';
import { stripCredentials } from '../../backoffice/model';
import { parseCliArgs } from '../../scripts/agent-audit';
import {
  executeApplyRepoFixes,
  parseApplyCliArgs,
  validateFixBranchName,
  validateRepoSlug,
} from '../../scripts/apply-repo-fixes';
import {
  MCP_TOOLS,
  handleJsonRpcMessage,
  handleMcpToolCall,
} from '../../scripts/mcp-server';
import {
  computeScoreDeltaReport,
  executeVerifyFix,
  parseVerifyCliArgs,
} from '../../scripts/verify-fix';

function makeMinimalAudit(findings: AuditResult['findings']): AuditResult {
  return {
    schemaVersion: '1.0',
    requestedUrl: 'https://example-resort.ph',
    finalUrl: 'https://example-resort.ph/',
    auditedAt: new Date().toISOString(),
    httpStatus: 200,
    ttfbMs: 180,
    htmlBytes: 24000,
    isHttps: true,
    fetchError: null,
    parsed: {
      title: 'Example Island Resort | Book Direct',
      titleLength: 35,
      metaDescription:
        'Book direct beachfront villas and island tours with instant WhatsApp confirmation.',
      metaDescriptionLength: 82,
      canonical: 'https://example-resort.ph/',
      viewport: 'width=device-width, initial-scale=1',
      htmlLang: 'en',
      h1Count: 1,
      h2Count: 3,
      headings: ['Example Island Resort'],
      ogSiteName: 'Example Island Resort',
      ogTitle: 'Example Island Resort',
      ogDescription: 'Beachfront villas',
      ogImage: 'https://example-resort.ph/hero.jpg',
      metaRobots: null,
      noindex: false,
      imagesTotal: 8,
      imagesMissingAlt: 0,
      jsonLdTypes: ['Hotel'],
      jsonLdInvalidCount: 0,
      links: {
        tel: ['tel:+639171234567'],
        mailto: ['mailto:stay@example-resort.ph'],
        whatsapp: ['https://wa.me/639171234567'],
        messenger: [],
        viber: [],
        facebook: ['https://facebook.com/exampleresort'],
        instagram: [],
        tiktok: [],
        tripadvisor: [],
        bookingCom: [],
        agoda: [],
        airbnb: [],
        mapLinks: [],
        onSiteBooking: [],
        bookingEngines: [],
        bookingEngineWidgets: [],
        otaBooking: [],
        otaReview: [],
        reservationForms: [],
        otherBooking: [],
      },
      formCount: 1,
      bookingFormCount: 0,
      bookingFormActions: [],
      newsletterFormCount: 0,
      ctaTexts: ['Book Now'],
    },
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: {
      scores: { performance: 85, seo: 92, accessibility: 88, bestPractices: 90 },
      fcpMs: 1400,
      lcpMs: 2200,
      cls: 0.04,
      tbtMs: 110,
      speedIndexMs: 2100,
      totalByteWeight: 950000,
      opportunities: [],
    },
    speedReason: null,
    findings,
  };
}

test('category weights sum strictly to 100', () => {
  const sum = AUDIT_CATEGORIES.reduce((acc, c) => acc + c.weight, 0);
  assert.equal(sum, 100);
});

test('RAG and letter grade boundaries match specification', () => {
  assert.equal(getRagBand(80), 'green');
  assert.equal(getRagBand(79), 'amber');
  assert.equal(getRagBand(50), 'amber');
  assert.equal(getRagBand(49), 'red');
  assert.equal(getRagBand(null), 'unknown');

  assert.equal(getLetterGrade(90), 'A');
  assert.equal(getLetterGrade(89), 'B');
  assert.equal(getLetterGrade(80), 'B');
  assert.equal(getLetterGrade(79), 'C');
  assert.equal(getLetterGrade(65), 'C');
  assert.equal(getLetterGrade(64), 'D');
  assert.equal(getLetterGrade(50), 'D');
  assert.equal(getLetterGrade(49), 'F');
  assert.equal(getLetterGrade(null), 'N/A');
});

test('computeScorecard renormalizes unknown categories and computes completeness', () => {
  const manual = createEmptyManualFootprint(); // all GBP/Social/NAP are unknown
  const assumptions = createDefaultAssumptions();
  const audit = makeMinimalAudit([
    {
      id: 'seo-https',
      category: 'seo',
      label: 'HTTPS',
      status: 'pass',
      evidence: 'HTTPS active',
      fix: 'None',
      businessImpact: 'Security',
      weight: 5,
    },
    {
      id: 'contact-tel',
      category: 'contact',
      label: 'tel:',
      status: 'fail',
      evidence: 'None',
      fix: 'Add tel:',
      businessImpact: 'Calls',
      weight: 5,
    },
    {
      id: 'speed-lcp',
      category: 'speed',
      label: 'LCP',
      status: 'unknown',
      evidence: 'Timeout',
      fix: 'Optimize',
      businessImpact: 'Speed',
      weight: 5,
    },
  ]);

  const card = computeScorecard(audit, manual, assumptions);
  // Active categories: seo (weight 20, score 100) and contact (weight 20, score 0)
  // Speed & gbp & social are all unknown -> effectiveWeight renormalizes seo & contact to 50% each
  const seoCat = card.categories.find((c) => c.id === 'seo');
  const contactCat = card.categories.find((c) => c.id === 'contact');
  const speedCat = card.categories.find((c) => c.id === 'speed');

  assert.equal(seoCat?.score, 100);
  assert.equal(seoCat?.effectiveWeight, 50);
  assert.equal(contactCat?.score, 0);
  assert.equal(contactCat?.effectiveWeight, 50);
  assert.equal(speedCat?.score, null);
  assert.equal(speedCat?.effectiveWeight, 0);
  assert.equal(card.overallScore, 50);
  assert.equal(card.rag, 'amber');
  assert.ok(card.dataCompletenessPct > 0 && card.dataCompletenessPct < 100);
  assert.equal(card.fixFirst[0]?.id, 'contact-tel');
});

test('NAP normalization handles +63 / 0917 formats, legal suffixes, and address token overlap', () => {
  assert.equal(normalizePhone('09171234567'), '09171234567');
  assert.equal(normalizePhone('+639171234567'), '09171234567');
  assert.equal(normalizePhone('0917 123 4567'), '09171234567');
  assert.equal(normalizePhone('63-917-123-4567'), '09171234567');

  assert.equal(
    normalizeBusinessName('Palawan Cove Resort, Inc.'),
    normalizeBusinessName('Palawan Cove Resort')
  );

  const overlapHigh = addressTokenOverlap(
    '123 Rizal St, Brgy Poblacion, El Nido, Palawan',
    '123 Rizal Street Barangay Poblacion El Nido Palawan'
  );
  assert.ok(overlapHigh >= 0.6, `Expected overlap >= 0.6, got ${overlapHigh}`);

  const overlapLow = addressTokenOverlap(
    '123 Rizal St, El Nido, Palawan',
    '99 Ayala Ave, Makati, Metro Manila'
  );
  assert.ok(overlapLow < 0.6);

  const manual = createEmptyManualFootprint();
  manual.nap = {
    businessName: 'Palawan Cove Resort Inc.',
    fullAddress: '123 Rizal St, Brgy Poblacion, El Nido, Palawan',
    phone: '+63 917 123 4567',
  };
  manual.listings[0] = {
    ...manual.listings[0],
    listed: 'yes',
    seenName: 'Palawan Cove Resort',
    seenAddress: '123 Rizal Street, Barangay Poblacion, El Nido, Palawan',
    seenPhone: '09171234567',
  };
  manual.listings[1] = {
    ...manual.listings[1],
    listed: 'yes',
    seenName: 'Palawan Cove Hotel',
    seenAddress: 'Different Beach Rd, Coron',
    seenPhone: '09189990000',
  };

  const matchCheck = compareListingNap(manual.nap, manual.listings[0]);
  assert.equal(matchCheck.overallStatus, 'match');

  const mismatchCheck = compareListingNap(manual.nap, manual.listings[1]);
  assert.equal(mismatchCheck.overallStatus, 'mismatch');
  assert.deepEqual(mismatchCheck.mismatchFields, ['Name', 'Address', 'Phone']);

  const summary = evaluateNapConsistency(manual);
  assert.equal(summary.checkedCount, 2);
  assert.equal(summary.matchedCount, 1);
  assert.equal(summary.mismatchedCount, 1);
});

test('manualFootprintToFindings applies deterministic thresholds for GBP reviews, rating, photos', () => {
  const manual = createEmptyManualFootprint();
  manual.gbp.reviewCount = 52;
  manual.gbp.averageRating = 4.2;
  manual.gbp.photoCount = 6;

  const findings = manualFootprintToFindings(manual, new Date('2026-06-01T00:00:00Z'));
  const reviews = findings.find((f) => f.id === 'gbp-reviews-count');
  const rating = findings.find((f) => f.id === 'gbp-rating');
  const photos = findings.find((f) => f.id === 'gbp-photos');

  assert.equal(reviews?.status, 'pass');
  assert.equal(rating?.status, 'warn');
  assert.equal(photos?.status, 'fail');
});

test('parseHtmlWithCheerio and buildAutomatedFindings check LCP thresholds, tel/wa, JSON-LD', () => {
  const sampleHtml = `<!doctype html>
  <html lang="en">
    <head>
      <title>El Nido Eco Suites | Beachfront Villas</title>
      <meta name="description" content="Direct beachfront eco suites in El Nido with airport pickup, island hopping tours, and instant chat reservations." />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <link rel="canonical" href="https://elnido-eco.example/" />
      <meta property="og:title" content="El Nido Eco Suites" />
      <meta property="og:image" content="https://elnido-eco.example/og.jpg" />
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Hotel","name":"El Nido Eco Suites"}</script>
    </head>
    <body>
      <h1>Beachfront Suites in El Nido</h1>
      <a href="tel:+639171234567">Call us</a>
      <a href="https://wa.me/639171234567">WhatsApp</a>
      <a href="https://facebook.com/elnidoeco">Facebook</a>
      <button>Book Now</button>
      <img src="/room.jpg" alt="Oceanfront suite" />
    </body>
  </html>`;

  const parsed = parseHtmlWithCheerio(sampleHtml);
  assert.equal(parsed.h1Count, 1);
  assert.deepEqual(parsed.jsonLdTypes, ['Hotel']);
  assert.equal(parsed.links.tel.length, 1);
  assert.equal(parsed.links.whatsapp.length, 1);
  assert.deepEqual(parsed.ctaTexts, ['Call us', 'WhatsApp', 'Book Now']);

  const findings = buildAutomatedFindings({
    isHttps: true,
    fetchError: null,
    ttfbMs: 650,
    ttfbSampleCount: 3,
    parsed,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: {
      scores: { performance: 65, seo: 95, accessibility: 90, bestPractices: 92 },
      fcpMs: 1800,
      lcpMs: 4200, // > 4.0s => fail
      cls: 0.05,
      tbtMs: 150,
      speedIndexMs: 2600,
      totalByteWeight: 1200000,
      opportunities: [],
    },
    speedReason: null,
  });

  const lcp = findings.find((f) => f.id === 'speed-lcp');
  const perf = findings.find((f) => f.id === 'speed-performance');
  const jsonLd = findings.find((f) => f.id === 'seo-jsonld-business-type');
  const ttfb = findings.find((f) => f.id === 'server-ttfb');
  const cta = findings.find((f) => f.id === 'contact-booking-cta');

  assert.equal(lcp?.status, 'fail');
  assert.equal(perf?.status, 'warn');
  assert.equal(jsonLd?.status, 'pass');
  assert.equal(ttfb?.status, 'pass');
  assert.equal(ttfb?.weight, 2);
  assert.equal(ttfb?.evidence, 'Median TTFB 650 ms (3 requests)');
  assert.equal(cta?.label, 'Clear booking / contact call-to-action');
  assert.ok(cta?.evidence.includes('Call us') && cta?.evidence.includes('WhatsApp'));
});

test('selectJsonLdBusinessType and buildValidatedJsonLd never emit aggregateRating and produce valid JSON', () => {
  assert.equal(selectJsonLdBusinessType('Boutique Beach Resort'), 'Hotel');
  assert.equal(selectJsonLdBusinessType('Seafood Restaurant'), 'Restaurant');
  assert.equal(selectJsonLdBusinessType('Dental Clinic'), 'MedicalClinic');
  assert.equal(selectJsonLdBusinessType('General Plumbing'), 'LocalBusiness');

  const manual = createEmptyManualFootprint();
  manual.nap = {
    businessName: 'Coral Bay Resort',
    fullAddress: 'Corong-Corong, El Nido, Palawan',
    phone: '+63 917 555 0101',
  };
  manual.gbp.averageRating = 4.9;
  manual.gbp.reviewCount = 120;
  manual.openingHoursText = 'Daily 07:00-22:00';
  manual.priceRange = 'PHP 4,500 - PHP 12,000';

  const result = buildValidatedJsonLd(
    {
      clientName: 'Coral Bay Resort',
      businessType: 'Boutique Beach Resort',
      brief: 'Direct beachfront bookings',
      brandColor: '#0F766E',
      logoDataUrl: null,
    },
    {
      enabled: true,
      serviceArea: 'El Nido, Palawan',
      primaryOffer: 'Beachfront villas and private island tours',
      keyDifferentiator: 'Direct rate guarantee',
      websiteUrl: 'https://coralbay.example',
      contactInfo: 'WhatsApp & direct phone',
      faqs: [{ question: 'Do you include breakfast?', answer: 'Yes, daily breakfast is included.' }],
    },
    null,
    manual
  );

  assert.equal(result.valid, true);
  assert.equal(result.selectedType, 'Hotel');
  assert.equal(result.rawJson.includes('aggregateRating'), false);
  const parsed = JSON.parse(result.rawJson);
  assert.equal(parsed['@graph'][0]['@type'], 'Hotel');
  assert.equal(parsed['@graph'][1]['@type'], 'FAQPage');
});

test('computeIgnoredLeadsEstimate hides when monthlyVisitors is unknown and computes 0.6x-1.4x range when set', () => {
  const manual = createEmptyManualFootprint();
  const assumptions = createDefaultAssumptions();
  const findings = [
    {
      id: 'speed-lcp',
      category: 'speed' as const,
      label: 'LCP',
      status: 'fail' as const, // +10%
      evidence: '4.8s',
      fix: 'Compress',
      businessImpact: 'Bounce',
      weight: 5,
    },
    {
      id: 'contact-tel',
      category: 'contact' as const,
      label: 'tel:',
      status: 'fail' as const,
      evidence: 'None',
      fix: 'Add tel:',
      businessImpact: 'Calls',
      weight: 5,
    },
    {
      id: 'contact-messaging',
      category: 'contact' as const,
      label: 'messaging',
      status: 'fail' as const, // both tel + messaging fail => +10%
      evidence: 'None',
      fix: 'Add chat',
      businessImpact: 'Chat',
      weight: 5,
    },
  ];

  const hidden = computeIgnoredLeadsEstimate(findings, manual, assumptions);
  assert.equal(hidden.visible, false);
  assert.equal(hidden.effectiveLossPct, 20);

  assumptions.monthlyVisitors = 1000;
  assumptions.inquiryRatePct = 2; // 20 expected inquiries * 20% loss = 4 central lost
  assumptions.avgBookingValuePhp = 5000;
  const shown = computeIgnoredLeadsEstimate(findings, manual, assumptions);
  assert.equal(shown.visible, true);
  assert.equal(shown.inquiriesLostLow, 2.4); // 4 * 0.6
  assert.equal(shown.inquiriesLostHigh, 5.6); // 4 * 1.4
  assert.equal(shown.revenueLostPhpLow, 12000);
  assert.equal(shown.revenueLostPhpHigh, 28000);

  // Loss-rate provenance: all three rates came from defaults here
  assert.deepEqual(shown.ratesSource, {
    slowLoad: 'default',
    missingContact: 'default',
    lowReviewTrust: 'default',
  });

  // User-entered rates are marked custom
  assumptions.slowLoadLossPct = 15;
  assumptions.lowReviewTrustLossPct = 0;
  const custom = computeIgnoredLeadsEstimate(findings, manual, assumptions);
  assert.deepEqual(custom.ratesSource, {
    slowLoad: 'custom',
    missingContact: 'default',
    lowReviewTrust: 'custom',
  });
  assert.equal(custom.effectiveLossPct, 25); // 15 (custom slow) + 10 (default contact) + 0 (custom review)
});

test('migrateImportedBundle loads v1 JSON without audit fields and walkthrough schema validates findingRefs', () => {
  const v1Bundle = {
    exportedAt: '2026-01-01T00:00:00.000Z',
    project: {
      clientName: 'Old Export Client',
      businessType: 'Cafe',
      brief: 'Coffee shop',
      brandColor: '#112233',
      logoDataUrl: null,
    },
    walkthrough: {
      title: 'Old Walkthrough',
      scenes: [
        {
          screenshotIndex: 0,
          narration: 'Welcome to our cafe.',
          caption: 'Welcome',
          highlight: { x: 10, y: 10, w: 30, h: 20 },
        },
      ],
      outcomes: [{ title: 'More Foot Traffic', description: 'Clear menu online.' }],
      roadmap: [{ quarter: 'Q1', items: ['Launch menu'] }],
    },
    footprint: [],
    pricingTiers: [],
  };

  const migrated = migrateImportedBundle(v1Bundle);
  assert.equal(migrated.project?.clientName, 'Old Export Client');
  assert.equal(migrated.audit, null);
  assert.ok(migrated.manualFootprint);
  assert.ok(migrated.assumptions);

  const schema = createWalkthroughSchema(2, ['speed-lcp', 'contact-tel']);
  const valid = schema.safeParse({
    ...v1Bundle.walkthrough,
    scenes: [
      {
        ...v1Bundle.walkthrough.scenes[0],
        findingRefs: ['speed-lcp'],
      },
    ],
  });
  assert.equal(valid.success, true);

  const invalid = schema.safeParse({
    ...v1Bundle.walkthrough,
    scenes: [
      {
        ...v1Bundle.walkthrough.scenes[0],
        findingRefs: ['invented-finding-id'],
      },
    ],
  });
  assert.equal(invalid.success, false);
});

test('PATCH: <50% measured category shows Insufficient data and is excluded from overall score', () => {
  const manual = createEmptyManualFootprint();
  const assumptions = createDefaultAssumptions();
  // Social category will have 1 pass (social-profile-links) + 3 unknown (fb, ig, nap) = 25% < 50%
  const audit = makeMinimalAudit([
    {
      id: 'social-profile-links',
      category: 'social',
      label: 'Social links',
      status: 'pass',
      evidence: 'Facebook=1',
      fix: 'None',
      businessImpact: 'Proof',
      weight: 2,
    },
    {
      id: 'seo-https',
      category: 'seo',
      label: 'HTTPS',
      status: 'pass',
      evidence: 'HTTPS active',
      fix: 'None',
      businessImpact: 'Security',
      weight: 5,
    },
    {
      id: 'contact-tel',
      category: 'contact',
      label: 'tel:',
      status: 'fail',
      evidence: 'None',
      fix: 'Add tel:',
      businessImpact: 'Calls',
      weight: 5,
    },
  ]);

  const card = computeScorecard(audit, manual, assumptions);
  const socialCat = card.categories.find((c) => c.id === 'social');
  assert.equal(socialCat?.knownCount, 1);
  assert.equal(socialCat?.totalCount, 4);
  assert.equal(socialCat?.insufficientData, true);
  assert.equal(socialCat?.score, null);
  assert.equal(socialCat?.rag, 'unknown');
  assert.equal(socialCat?.effectiveWeight, 0);
  // Only seo (100, base 20) and contact (0, base 20) remain active -> overall 50
  assert.equal(card.overallScore, 50);
  assert.equal(card.isProvisional, true);

  const outreach = buildOutreachSummary('Example Island Resort', 'https://example-resort.ph', card);
  assert.equal(outreach.includes('[Provisional]'), false);
  assert.equal(outreach.includes('Add Google Business Profile data for a final grade.'), false);
  assert.ok(
    outreach.includes(
      '50/100 (preliminary, based on your public website — reviews not checked)'
    )
  );
});

test('PATCH: TTFB thresholds (<=800 pass, <=1800 warn, >1800 fail) and expanded CTA & client name rules', () => {
  const html = `<!doctype html>
  <html lang="en">
    <head>
      <title>Boracay Sands — Official Beachfront Resort</title>
      <meta property="og:site_name" content="Boracay Sands" />
    </head>
    <body>
      <a href="https://m.me/boracaysands">Chat Messenger</a>
      <a href="/rates">Check Rates</a>
      <button>Magpa-book</button>
    </body>
  </html>`;

  const parsed = parseHtmlWithCheerio(html);
  assert.equal(parsed.ogSiteName, 'Boracay Sands');
  assert.deepEqual(parsed.ctaTexts, ['Chat Messenger', 'Check Rates', 'Magpa-book']);

  const warnTtfb = buildAutomatedFindings({
    isHttps: true,
    fetchError: null,
    ttfbMs: 1250,
    ttfbSampleCount: 3,
    parsed,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: 'Skipped',
  }).find((f) => f.id === 'server-ttfb');
  assert.equal(warnTtfb?.status, 'warn');
  assert.equal(warnTtfb?.evidence, 'Median TTFB 1250 ms (3 requests)');

  const failTtfb = buildAutomatedFindings({
    isHttps: true,
    fetchError: null,
    ttfbMs: 2100,
    ttfbSampleCount: 3,
    parsed,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: 'Skipped',
  }).find((f) => f.id === 'server-ttfb');
  assert.equal(failTtfb?.status, 'fail');

  assert.equal(cleanTitleToBrandName('Palawan Cove — Luxury Tours | El Nido'), 'Palawan Cove');
  assert.equal(cleanTitleToBrandName('Manila Bistro | Authentic Seafood'), 'Manila Bistro');
  assert.equal(cleanTitleToBrandName('Coron Dive Shop - Official Site'), 'Coron Dive Shop');

  assert.equal(
    deriveClientName({
      explicitClientName: 'Boracay Sands — Official Beachfront Resort',
      ogSiteName: 'Boracay Sands',
      pageTitle: 'Boracay Sands — Official Beachfront Resort',
      fallbackUrl: 'https://boracaysands.example',
    }),
    'Boracay Sands'
  );
  assert.equal(
    deriveClientName({
      ogSiteName: null,
      pageTitle: 'Palawan Cove | Beach Villas - El Nido',
      fallbackUrl: 'https://palawancove.example',
    }),
    'Palawan Cove'
  );
});

test('SECURITY: IPv6 SSRF forms, URL credentials, and non-web ports are blocked', async () => {
  // Direct IPv6 & IPv4-mapped IPv6 address classifier checks
  assert.equal(isPrivateOrBlockedIp('::1'), true);
  assert.equal(isPrivateOrBlockedIp('[::1]'), true);
  assert.equal(isPrivateOrBlockedIp('::'), true);
  assert.equal(isPrivateOrBlockedIp('::ffff:7f00:1'), true);
  assert.equal(isPrivateOrBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrBlockedIp('fe80::1'), true);
  assert.equal(isPrivateOrBlockedIp('fc00::1'), true);
  assert.equal(isPrivateOrBlockedIp('ff02::1'), true);
  assert.equal(isPrivateOrBlockedIp('2606:4700:4700::1111'), false);

  const blockedUrls = [
    'http://[::1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'http://user:pass@example.com/',
    'https://example.com:22/',
    'https://example.com:6379/',
    'https://example.com:8080/',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(
      () => validatePublicTargetUrl(url),
      (err: unknown) => err instanceof SsrfBlockedError && err.statusCode === 403,
      `Expected 403 SsrfBlockedError for ${url}`
    );
  }

  const allowedIpv6 = await validatePublicTargetUrl('https://[2606:4700:4700::1111]:443/');
  assert.equal(allowedIpv6.hostname, '[2606:4700:4700::1111]');
});

test('SECURITY: constant-time bearer token compare and rate limiter pruning', () => {
  assert.equal(isBearerTokenValid('Bearer top-secret-token', 'top-secret-token'), true);
  assert.equal(isBearerTokenValid('bearer top-secret-token', 'top-secret-token'), true);
  assert.equal(isBearerTokenValid('Bearer wrong-token', 'top-secret-token'), false);
  assert.equal(isBearerTokenValid('Bearer short', 'top-secret-token'), false);
  assert.equal(isBearerTokenValid('Basic top-secret-token', 'top-secret-token'), false);
  assert.equal(isBearerTokenValid(undefined, 'top-secret-token'), false);
  assert.equal(isBearerTokenValid(undefined, ''), true);

  const limiter = new SlidingWindowRateLimiter({ windowMs: 60_000, maxKeys: 3 });
  assert.equal(limiter.check('audit:1.1.1.1', 2, 1000), true);
  assert.equal(limiter.check('audit:1.1.1.1', 2, 2000), true);
  assert.equal(limiter.check('audit:1.1.1.1', 2, 3000), false);

  // Prune expired buckets after window elapses
  assert.equal(limiter.prune(70_000), 1);
  assert.equal(limiter.size(), 0);
  assert.equal(limiter.check('audit:1.1.1.1', 2, 70_000), true);

  // Cap map size cleanly when unique keys exceed maxKeys
  assert.equal(limiter.check('audit:2.2.2.2', 2, 70_100), true);
  assert.equal(limiter.check('audit:3.3.3.3', 2, 70_200), true);
  assert.equal(limiter.check('audit:4.4.4.4', 2, 70_300), true);
  assert.equal(limiter.size(), 3);

  // Eviction removes the least recently used key, not the first-inserted one
  const lru = new SlidingWindowRateLimiter({ windowMs: 60_000, maxKeys: 2 });
  assert.equal(lru.check('a', 10, 1000), true);
  assert.equal(lru.check('b', 10, 2000), true);
  assert.equal(lru.check('a', 10, 3000), true); // 'a' touched again: most recently used
  assert.equal(lru.check('c', 10, 4000), true); // evicts 'b' (LRU), keeps 'a'
  assert.equal(lru.size(), 2);
  assert.equal(lru.check('a', 2, 5000), false); // 'a' kept its hit history (2 hits >= limit 2)
  assert.equal(lru.check('b', 1, 6000), true); // 'b' starts a fresh bucket after eviction
  assert.equal(lru.check('b', 1, 6100), false);
});

test('BATCH 2: Cloudflare challenge page (HTTP 200 and HTTP 403) sets contentSource blocked and marks checks unknown', async () => {
  const cfChallengeHtml = `<!doctype html>
  <html>
    <head><title>Just a moment...</title></head>
    <body>
      <div id="cf-chl-widget">Checking your browser before accessing the site. Verify you are human.</div>
    </body>
  </html>`;

  assert.equal(inspectHtmlContent(cfChallengeHtml, 200).classification, 'bot-wall');
  assert.equal(inspectHtmlContent('<html><body>Forbidden</body></html>', 403).classification, 'bot-wall');

  const res200 = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://blocked-resort.example',
    finalUrl: 'https://blocked-resort.example/',
    httpStatus: 200,
    html: cfChallengeHtml,
    fetchError: null,
    isHttps: true,
    ttfbMs: 120,
    ttfbSampleCount: 3,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: {
      scores: { performance: 99, seo: 99, accessibility: 99, bestPractices: 99 },
      fcpMs: 500,
      lcpMs: 800,
      cls: 0,
      tbtMs: 0,
      speedIndexMs: 700,
      totalByteWeight: 10000,
      opportunities: [],
    },
    speedReason: null,
  });

  assert.equal(res200.contentSource, 'blocked');
  assert.equal(res200.parsed, null);
  assert.equal(res200.auditNotes[0]?.code, 'bot-wall');

  const lcp = res200.findings.find((f) => f.id === 'speed-lcp');
  const title = res200.findings.find((f) => f.id === 'seo-title-length');
  const cta = res200.findings.find((f) => f.id === 'contact-booking-cta');
  assert.equal(lcp?.status, 'unknown');
  assert.equal(lcp?.evidence, 'This site blocks automated checks');
  assert.equal(title?.status, 'unknown');
  assert.equal(title?.evidence, 'This site blocks automated checks');
  assert.equal(cta?.status, 'unknown');

  const res403 = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://blocked-resort.example',
    finalUrl: 'https://blocked-resort.example/',
    httpStatus: 403,
    html: '<html><body>Access Denied</body></html>',
    fetchError: 'Website returned HTTP 403.',
    isHttps: true,
    ttfbMs: 95,
    ttfbSampleCount: 3,
    robotsTxt: { exists: false, allowsIndexing: true },
    sitemapXml: { exists: false },
    speed: null,
    speedReason: 'Website returned HTTP 403.',
  });

  assert.equal(res403.contentSource, 'blocked');
  assert.equal(res403.auditNotes[0]?.code, 'bot-wall');
  assert.equal(res403.findings.find((f) => f.id === 'seo-robots')?.status, 'unknown');
});

test('REPORT ACCURACY: body-text bot-wall signal only fires on short challenge-like pages', () => {
  const normalWithCaptcha = `<!doctype html>
  <html lang="en">
    <head><title>Island Hopping Tours | Palawan Adventures</title></head>
    <body>
      <h1>Island Hopping Tours</h1>
      <p>Our booking form is protected by reCAPTCHA and your details stay private.</p>
      ${'<p>Guests love our Palawan lagoon cruises, grilled seafood lunches, and sunset paddles between the limestone cliffs of Bacuit Bay every single day.</p>'.repeat(40)}
    </body>
  </html>`;
  const normalInspection = inspectHtmlContent(normalWithCaptcha, 200);
  assert.equal(normalInspection.classification, 'normal');

  const shortChallengeNoTitle = `<!doctype html>
  <html><body><div class="challenge">Please complete the captcha to continue. Verify you are human to access this site.</div></body></html>`;
  assert.equal(inspectHtmlContent(shortChallengeNoTitle, 200).classification, 'bot-wall');

  // Title and HTTP status signals stay unconditional
  assert.equal(
    inspectHtmlContent('<html><head><title>Just a moment...</title></head></html>', 200)
      .classification,
    'bot-wall'
  );
  assert.equal(inspectHtmlContent('<html><body>Denied</body></html>', 403).classification, 'bot-wall');
});

test('REPORT ACCURACY: HTTP 200 bot-wall requires specific challenge wording or markers, not bare words', () => {
  // ~1,200-character normal page mentioning both phrases that used to
  // false-positive ("protected by reCAPTCHA", "just a moment from the beach").
  const normalLongHtml = `<!doctype html>
<html lang="en">
  <head><title>Palawan Adventures | Island Hopping Tours</title></head>
  <body>
    <h1>Island Hopping Tours</h1>
    <p>Our booking form is protected by reCAPTCHA, and it takes just a moment from the beach to the first lagoon.</p>
    ${'<p>Guests love the Palawan lagoon cruises, grilled seafood lunches and sunset paddles between the limestone cliffs of Bacuit Bay, with licensed boats and certified guides.</p>'.repeat(6)}
  </body>
</html>`;
  const inspection = inspectHtmlContent(normalLongHtml, 200);
  const bodyLength = inspection.visibleBodyLength;
  assert.ok(bodyLength > 1000 && bodyLength < 1500, `fixture body is ${bodyLength} chars`);
  assert.equal(inspection.classification, 'normal');

  // Short normal pages: bare challenge words alone are never sufficient.
  assert.equal(
    inspectHtmlContent(
      '<html><head><title>Sunset Cruises</title></head><body><p>Just a moment from the beach — sunset cruises now boarding nightly.</p></body></html>',
      200
    ).classification,
    'normal'
  );
  assert.equal(
    inspectHtmlContent(
      '<html><body><p>Our booking form is protected by reCAPTCHA. Daily tours leave from the beach at 9 am.</p></body></html>',
      200
    ).classification,
    'normal'
  );
  assert.equal(
    inspectHtmlContent(
      '<html><body><p>Learn how we reduced access denied errors on the booking page last month.</p></body></html>',
      200
    ).classification,
    'normal'
  );
  assert.equal(
    inspectHtmlContent(
      '<html><head><title>Just a Moment of Your Time | Beach Diaries</title></head><body><p>A short diary entry about patience at the pier.</p></body></html>',
      200
    ).classification,
    'normal'
  );

  // Real challenge pages (HTTP 200) are still caught.
  const cfManaged = `<!doctype html>
<html><head><title>Just a moment...</title></head>
<body><div class="cf-chl-widget cf-chl-widget-k8sdf"></div>
<script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script>
<div id="cf-please-wait">Please stand by, while we are checking your browser!</div>
<p>Verify you are human by completing the action below. Performance &amp; security by Cloudflare</p></body></html>`;
  assert.equal(inspectHtmlContent(cfManaged, 200).classification, 'bot-wall');

  assert.equal(
    inspectHtmlContent(
      '<html><head><title>Checking your browser before accessing lagoon.example</title></head><body><p>Please stand by, while we are checking your browser! Please enable Cookies and reload the page.</p></body></html>',
      200
    ).classification,
    'bot-wall'
  );
  assert.equal(
    inspectHtmlContent(
      '<html><head><title>Attention Required! | Cloudflare</title></head><body><p>Sorry, you have been blocked. Cloudflare Ray ID: 8f2c9d0e1a2b3c4d</p></body></html>',
      200
    ).classification,
    'bot-wall'
  );
  assert.equal(
    inspectHtmlContent(
      '<html><head><title>Site access</title></head><body>Request unsuccessful. Incapsula incident ID: 123400000012345678-987654321</body></html>',
      200
    ).classification,
    'bot-wall'
  );
  // Specific challenge wording without any vendor markers, tiny body.
  assert.equal(
    inspectHtmlContent(
      '<html><head><title>Site access</title></head><body><p>To continue, complete the security check below. Press &amp; hold to confirm you are not a robot.</p></body></html>',
      200
    ).classification,
    'bot-wall'
  );
  // Status codes stay unconditional.
  assert.equal(inspectHtmlContent('<html><body>Anything at all</body></html>', 429).classification, 'bot-wall');
});

test('REPORT ACCURACY: noindex from meta robots, meta googlebot and X-Robots-Tag fails with top SEO weight', async () => {
  const baseInput = {
    isHttps: true,
    fetchError: null,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: null,
  };

  const metaFindings = buildAutomatedFindings({
    ...baseInput,
    parsed: parseHtmlWithCheerio(
      '<!doctype html><html><head><title>T</title><meta name="ROBOTS" content="noindex, nofollow"></head><body><h1>x</h1></body></html>'
    ),
  });
  const metaNoindex = metaFindings.find((f) => f.id === 'seo-noindex');
  assert.equal(metaNoindex?.status, 'fail');
  assert.equal(metaNoindex?.weight, 5);
  assert.match(metaNoindex?.evidence ?? '', /noindex, nofollow/);

  const googlebotFindings = buildAutomatedFindings({
    ...baseInput,
    parsed: parseHtmlWithCheerio(
      '<html><head><meta name="GoogleBot" content="noindex"></head><body>ok</body></html>'
    ),
  });
  assert.equal(googlebotFindings.find((f) => f.id === 'seo-noindex')?.status, 'fail');

  const headerFindings = buildAutomatedFindings({
    ...baseInput,
    parsed: null,
    xRobotsTag: 'noindex, nofollow',
  });
  const headerNoindex = headerFindings.find((f) => f.id === 'seo-noindex');
  assert.equal(headerNoindex?.status, 'fail');
  assert.match(headerNoindex?.evidence ?? '', /X-Robots-Tag/);

  const cleanFindings = buildAutomatedFindings({
    ...baseInput,
    parsed: parseHtmlWithCheerio('<html><head><title>T</title></head><body>ok</body></html>'),
  });
  const cleanNoindex = cleanFindings.find((f) => f.id === 'seo-noindex');
  assert.equal(cleanNoindex?.status, 'pass');

  const unknownFindings = buildAutomatedFindings({
    ...baseInput,
    parsed: null,
  });
  assert.equal(unknownFindings.find((f) => f.id === 'seo-noindex')?.status, 'unknown');

  const endToEnd = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://noindex-site.example',
    finalUrl: 'https://noindex-site.example/',
    httpStatus: 200,
    html: '<!doctype html><html><head><title>T</title><meta name="robots" content="noindex"></head><body><h1>Hidden page</h1></body></html>',
    fetchError: null,
    isHttps: true,
    ttfbMs: 100,
    ttfbSampleCount: 3,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: null,
    xRobotsTag: null,
  });
  const endToEndNoindex = endToEnd.findings.find((f) => f.id === 'seo-noindex');
  assert.equal(endToEndNoindex?.status, 'fail');
});

test('BATCH 2: soft-404 on HTTP 200 marks content findings unknown and adds soft-404 note', async () => {
  const soft404Html = `<!doctype html>
  <html>
    <head><title>404 - Page Not Found</title></head>
    <body>
      <main><h1>Page Not Found</h1><p>Sorry, nothing here.</p></main>
    </body>
  </html>`;

  assert.equal(inspectHtmlContent(soft404Html, 200).classification, 'soft-404');

  const res = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://missing-page.example',
    finalUrl: 'https://missing-page.example/',
    httpStatus: 200,
    html: soft404Html,
    fetchError: null,
    isHttps: true,
    ttfbMs: 220,
    ttfbSampleCount: 3,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: 'Skipped',
  });

  assert.equal(res.contentSource, 'raw');
  assert.equal(res.parsed, null);
  assert.equal(res.auditNotes.some((n) => n.code === 'soft-404'), true);
  assert.equal(res.findings.find((f) => f.id === 'seo-title-length')?.status, 'unknown');
  assert.equal(res.findings.find((f) => f.id === 'contact-tel')?.status, 'unknown');
  assert.equal(res.findings.find((f) => f.id === 'seo-https')?.status, 'pass');
});

test('BATCH 2: JS-rendered SPA shell uses mocked renderer and falls back cleanly when render fails', async () => {
  const spaShellHtml = `<!doctype html>
  <html lang="en">
    <head><title>Sunset Dive Resort</title></head>
    <body>
      <div id="root"></div>
      <noscript>Please enable JavaScript to view this site.</noscript>
    </body>
  </html>`;

  const renderedSpaHtml = `<!doctype html>
  <html lang="en">
    <head>
      <title>Sunset Dive Resort | Coron</title>
      <meta name="description" content="Direct dive packages and beachfront cottages in Coron, Palawan with instant chat booking." />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
    </head>
    <body>
      <h1>Sunset Dive Resort Coron</h1>
      <a href="tel:+639171112222">Call us</a>
      <button>Book Now</button>
    </body>
  </html>`;

  assert.equal(inspectHtmlContent(spaShellHtml, 200).classification, 'js-shell');

  const rendered = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://sunset-dive.example',
    finalUrl: 'https://sunset-dive.example/',
    httpStatus: 200,
    html: spaShellHtml,
    fetchError: null,
    isHttps: true,
    ttfbMs: 310,
    ttfbSampleCount: 3,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: null,
    renderJsShell: async () => renderedSpaHtml,
  });

  assert.equal(rendered.contentSource, 'rendered');
  assert.equal(rendered.auditNotes.some((n) => n.code === 'rendered'), true);
  assert.equal(rendered.parsed?.h1Count, 1);
  assert.equal(rendered.findings.find((f) => f.id === 'contact-tel')?.status, 'pass');
  assert.equal(rendered.findings.find((f) => f.id === 'contact-booking-cta')?.status, 'pass');

  const failedRender = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://sunset-dive.example',
    finalUrl: 'https://sunset-dive.example/',
    httpStatus: 200,
    html: spaShellHtml,
    fetchError: null,
    isHttps: true,
    ttfbMs: 310,
    ttfbSampleCount: 3,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: null,
    renderJsShell: async () => {
      throw new Error('Timed out waiting for JS');
    },
  });

  assert.equal(failedRender.contentSource, 'raw');
  assert.equal(failedRender.parsed, null);
  assert.equal(failedRender.auditNotes.some((n) => n.code === 'render-failed'), true);
  assert.equal(failedRender.findings.find((f) => f.id === 'contact-tel')?.status, 'unknown');
});

test('BATCH 2: normal HTML produces contentSource raw and no auditNotes', async () => {
  const normalHtml = `<!doctype html>
  <html lang="en">
    <head>
      <title>Harbor Kitchen | Fresh Seafood Dining</title>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
    </head>
    <body>
      <h1>Welcome to Harbor Kitchen</h1>
      <p>Fresh grilled seafood and sunset drinks every day from 11am to 10pm. Walk-ins welcome and reservations available online or via phone.</p>
      <p>Located along Bayfront Promenade with private dining rooms for family celebrations and corporate dinners.</p>
      <a href="/book">Reserve a Table</a>
    </body>
  </html>`;

  const res = await resolveHtmlContentAndFindings({
    requestedUrl: 'https://harborkitchen.example',
    finalUrl: 'https://harborkitchen.example/',
    httpStatus: 200,
    html: normalHtml,
    fetchError: null,
    isHttps: true,
    ttfbMs: 240,
    ttfbSampleCount: 3,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: null,
  });

  assert.equal(res.contentSource, 'raw');
  assert.deepEqual(res.auditNotes, []);
  assert.equal(res.redirectedFromHost, undefined);
  assert.equal(res.findings.find((f) => f.id === 'contact-booking-cta')?.status, 'pass');
});

test('BATCH 2: host switch flags different domains while ignoring www and http->https upgrades, plus outreach notes and old v1 AuditResult compatibility', () => {
  const sameHostHttps = evaluateHostSwitch('http://example.com', 'https://example.com/');
  assert.equal(sameHostHttps.redirectedFromHost, undefined);
  assert.equal(sameHostHttps.note, undefined);

  const sameHostWww = evaluateHostSwitch('https://example.com', 'https://www.example.com/');
  assert.equal(sameHostWww.redirectedFromHost, undefined);
  assert.equal(sameHostWww.note, undefined);

  const switchedHost = evaluateHostSwitch('https://reactjs.org/', 'https://react.dev/');
  assert.equal(switchedHost.redirectedFromHost, 'reactjs.org');
  assert.equal(switchedHost.note?.code, 'host-switch');
  assert.equal(switchedHost.note?.message, 'Requested reactjs.org but audited react.dev after redirect.');

  const card = computeScorecard(makeMinimalAudit([]), createEmptyManualFootprint(), createDefaultAssumptions());
  const outreach = buildOutreachSummary('React Docs', 'https://react.dev/', card, [
    switchedHost.note!,
  ]);
  assert.ok(outreach.includes('Note: Requested reactjs.org but audited react.dev after redirect.'));
  assert.equal(outreach.includes('host-switch'), false);

  // Old v1 AuditResult without Batch 2 optional fields parses cleanly
  const legacyAudit = makeMinimalAudit([]);
  const parsedLegacy = AuditResultSchema.safeParse(legacyAudit);
  assert.equal(parsedLegacy.success, true);
});

test('BATCH 3: isPrivateOrBlockedIp blocks NAT64/6to4/Teredo/Doc IPv6, unparseable IPv6, and reserved IPv4 ranges while allowing public IPs', async () => {
  const mustBlock = [
    '64:ff9b::7f00:1',
    '2002:a9fe:a9fe::',
    '2001::1',
    '2001:db8::1',
    '198.18.0.1',
    '198.19.255.254',
    '192.0.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '2001:::1',
    'not-an-ip-address',
  ];
  for (const ip of mustBlock) {
    assert.equal(isPrivateOrBlockedIp(ip), true, `Expected ${ip} to be blocked`);
  }

  const mustAllow = ['8.8.8.8', '2606:4700::1111', '2606:4700:4700::1111'];
  for (const ip of mustAllow) {
    assert.equal(isPrivateOrBlockedIp(ip), false, `Expected ${ip} to be allowed`);
  }

  for (const url of [
    'http://[64:ff9b::7f00:1]/',
    'http://[2002:a9fe:a9fe::]/',
    'http://198.18.0.1/',
  ]) {
    await assert.rejects(
      () => validatePublicTargetUrl(url),
      (err: unknown) => err instanceof SsrfBlockedError && err.statusCode === 403
    );
  }
});

test('BATCH 3: relay pre-DNS allowlist and Playwright net::ERR_* sanitization', () => {
  const allowed = parseAllowedRelayHosts(undefined);
  assert.throws(
    () => validateRelayUrlBeforeDns('https://evil.internal/v1/chat', allowed),
    (err: unknown) => err instanceof SsrfBlockedError && err.statusCode === 403
  );
  assert.throws(
    () => validateRelayUrlBeforeDns('http://openrouter.ai/api/v1/models', allowed),
    (err: unknown) => err instanceof SsrfBlockedError && err.statusCode === 403
  );
  const okUrl = validateRelayUrlBeforeDns('https://openrouter.ai/api/v1/models', allowed);
  assert.equal(okUrl.hostname, 'openrouter.ai');

  const sanitizedDns = sanitizePlaywrightNavigationError(
    'page.goto: net::ERR_NAME_NOT_RESOLVED at https://missing.example/'
  );
  assert.equal(sanitizedDns.includes('net::ERR_'), false);
  assert.ok(sanitizedDns.length > 10);

  const sanitizedDenied = sanitizePlaywrightNavigationError('net::ERR_ACCESS_DENIED');
  assert.equal(sanitizedDenied.includes('net::ERR_'), false);
});

test('BATCH 3: audit overall deadline returns partial results with timeout note, MAX_AUDIT_PENDING is 4, and disconnected job is skipped', async () => {
  assert.equal(MAX_AUDIT_PENDING, 4);

  const partial = await executeFullSiteAudit('https://slow-site.example/', {
    deadlineMs: 60,
    deps: {
      validateUrl: async (u) => new URL(u),
      fetchHtml: async (u) => {
        if (u.endsWith('/robots.txt') || u.endsWith('/sitemap.xml')) {
          return {
            finalUrl: u,
            statusCode: 200,
            ttfbMs: 10,
            bytes: 20,
            text: 'User-agent: *\nAllow: /',
            contentType: 'text/plain',
          };
        }
        return {
          finalUrl: 'https://slow-site.example/',
          statusCode: 200,
          ttfbMs: 120,
          bytes: 500,
          text: '<!doctype html><html lang="en"><head><title>Slow Example Resort Official</title></head><body><h1>Welcome</h1><a href="tel:+639171234567">Call us</a><p>Plenty of normal page text for testing partial deadline behavior accurately across steps.</p></body></html>',
          contentType: 'text/html',
        };
      },
      runSpeed: async (_u, signal) =>
        await new Promise((resolve) => {
          const timer = setTimeout(
            () => resolve({ speed: null, reason: 'Completed late' }),
            5000
          );
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve({ speed: null, reason: 'Audit took too long; partial results' });
          });
        }),
    },
  });

  assert.equal(partial.httpStatus, 200);
  assert.equal(partial.findings.find((f) => f.id === 'contact-tel')?.status, 'pass');
  assert.equal(partial.findings.find((f) => f.id === 'speed-lcp')?.status, 'unknown');
  assert.equal(
    partial.auditNotes?.some((n) => n.message === 'Audit took too long; partial results'),
    true
  );

  await assert.rejects(
    () =>
      enqueueAudit('http://127.0.0.1/', {
        shouldSkip: () => true,
      }),
    (err: unknown) => err instanceof AuditJobSkippedError
  );
});

test('BATCH 4: seo-robots, contact weights, speed-images-alt category, and CTA_PATTERN ignore/length rules', () => {
  const html = `<!doctype html>
  <html lang="en">
    <head><title>Island Sanctuary & Eco Tours</title></head>
    <body>
      <a href="/sanctuary">Nature Reserve</a>
      <a href="/marine-park">Marine Reserve</a>
      <a href="/info">Availability of fresh seasonal fruit daily</a>
      <a href="/this-is-too-long">Book your unforgettable luxury island resort getaway package with transfers today</a>
      <a href="/book">Reserve now</a>
      <button>Check availability</button>
      <a href="https://wa.me/639171234567">Chat with our front desk reservations specialist now</a>
    </body>
  </html>`;

  const parsed = parseHtmlWithCheerio(html);
  assert.equal(parsed.ctaTexts.includes('Nature Reserve'), false);
  assert.equal(parsed.ctaTexts.includes('Marine Reserve'), false);
  assert.equal(parsed.ctaTexts.some((t) => /availability of/i.test(t)), false);
  assert.equal(parsed.ctaTexts.some((t) => t.startsWith('Book your unforgettable')), false);
  assert.equal(parsed.ctaTexts.includes('Reserve now'), true);
  assert.equal(parsed.ctaTexts.includes('Check availability'), true);
  assert.equal(
    parsed.ctaTexts.includes('Chat with our front desk reservations specialist now'),
    true
  );

  const noRobotsFindings = buildAutomatedFindings({
    isHttps: true,
    fetchError: null,
    ttfbMs: 320,
    ttfbSampleCount: 3,
    parsed,
    robotsTxt: { exists: false, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: 'Skipped',
  });

  const robotsMissing = noRobotsFindings.find((f) => f.id === 'seo-robots');
  assert.equal(robotsMissing?.status, 'pass');
  assert.equal(robotsMissing?.evidence, 'No robots.txt (crawlers are allowed by default)');
  assert.equal(robotsMissing?.weight, 1);

  const imagesAlt = noRobotsFindings.find((f) => f.id === 'speed-images-alt');
  assert.equal(imagesAlt?.category, 'seo');

  assert.equal(noRobotsFindings.find((f) => f.id === 'contact-tel')?.weight, 3);
  assert.equal(noRobotsFindings.find((f) => f.id === 'contact-messaging')?.weight, 5);
  assert.equal(noRobotsFindings.find((f) => f.id === 'contact-booking-cta')?.weight, 5);
  assert.equal(noRobotsFindings.find((f) => f.id === 'contact-form-or-booking')?.weight, 3);

  const disallowRobots = buildAutomatedFindings({
    isHttps: true,
    fetchError: null,
    ttfbMs: 320,
    ttfbSampleCount: 3,
    parsed,
    robotsTxt: { exists: true, allowsIndexing: false },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: 'Skipped',
  }).find((f) => f.id === 'seo-robots');
  assert.equal(disallowRobots?.status, 'fail');
  assert.equal(disallowRobots?.weight, 5);
});

test('REPORT ACCURACY: alt="" is a valid decorative image; only a missing alt attribute counts', () => {
  const parsed = parseHtmlWithCheerio(
    '<html><body>' +
      '<img src="/hero.jpg" alt="Sunset over Bacuit Bay">' +
      '<img src="/divider.png" alt="">' +
      '<img src="/decoration.svg" alt="">  ' +
      '<img src="/wave.svg">' +
      '</body></html>'
  );
  assert.equal(parsed.imagesTotal, 4);
  assert.equal(parsed.imagesMissingAlt, 1);

  const findings = buildAutomatedFindings({
    isHttps: true,
    fetchError: null,
    ttfbMs: 320,
    ttfbSampleCount: 3,
    parsed,
    robotsTxt: { exists: true, allowsIndexing: true },
    sitemapXml: { exists: true },
    speed: null,
    speedReason: 'Skipped',
  });
  const altFinding = findings.find((f) => f.id === 'speed-images-alt');
  assert.equal(altFinding?.status, 'warn');
  assert.match(altFinding?.evidence ?? '', /1 of 4/);

  const allDecorative = parseHtmlWithCheerio(
    '<html><body>' +
      '<img src="/a.jpg" alt="Boat">' +
      '<img src="/b.png" alt="">' +
      '</body></html>'
  );
  assert.equal(allDecorative.imagesMissingAlt, 0);
  assert.equal(
    buildAutomatedFindings({
      isHttps: true,
      fetchError: null,
      ttfbMs: 320,
      ttfbSampleCount: 3,
      parsed: allDecorative,
      robotsTxt: { exists: true, allowsIndexing: true },
      sitemapXml: { exists: true },
      speed: null,
      speedReason: 'Skipped',
    }).find((f) => f.id === 'speed-images-alt')?.status,
    'pass'
  );
});

test('REPORT ACCURACY: fb.com and fb.me links count as Facebook links', () => {
  const parsed = parseHtmlWithCheerio(
    '<html><body>' +
      '<a href="https://www.facebook.com/exampleresort">Facebook</a>' +
      '<a href="https://fb.com/exampleresort">Short link</a>' +
      '<a href="https://fb.me/exampleresort/promo">Shared post</a>' +
      '<a href="https://instagram.com/exampleresort">Instagram</a>' +
      '</body></html>'
  );
  assert.equal(parsed.links.facebook.length, 3);
  assert.ok(parsed.links.facebook.includes('https://fb.com/exampleresort'));
  assert.ok(parsed.links.facebook.includes('https://fb.me/exampleresort/promo'));
  assert.equal(parsed.links.instagram.length, 1);
});

test('REPORT ACCURACY: sitemap declared via a Sitemap: line in robots.txt is checked through the safe fetch', async () => {
  const audit = await executeFullSiteAudit('https://robots-sitemap.example/', {
    deps: {
      validateUrl: async (u) => new URL(u),
      fetchHtml: async (u) => {
        if (u.endsWith('/robots.txt')) {
          return {
            finalUrl: u,
            statusCode: 200,
            ttfbMs: 10,
            bytes: 90,
            text: 'User-agent: *\nAllow: /\n# Sitemap: https://robots-sitemap.example/commented-out.xml\nSitemap: https://robots-sitemap.example/maps/index.xml',
            contentType: 'text/plain',
          };
        }
        if (u.endsWith('/sitemap.xml')) {
          return {
            finalUrl: u,
            statusCode: 404,
            ttfbMs: 10,
            bytes: 0,
            text: 'Not found',
            contentType: 'text/plain',
          };
        }
        if (u.endsWith('/maps/index.xml')) {
          return {
            finalUrl: u,
            statusCode: 200,
            ttfbMs: 10,
            bytes: 60,
            text: '<urlset><url><loc>https://robots-sitemap.example/tours</loc></url></urlset>',
            contentType: 'application/xml',
          };
        }
        return {
          finalUrl: 'https://robots-sitemap.example/',
          statusCode: 200,
          ttfbMs: 110,
          bytes: 320,
          text: '<!doctype html><html lang="en"><head><title>Robots Sitemap Resort</title></head><body><h1>Welcome</h1><p>Enough body copy for a normal classification in this test fixture page.</p></body></html>',
          contentType: 'text/html',
        };
      },
      runSpeed: async () => ({ speed: null, reason: 'Skipped in unit test' }),
    },
  });

  assert.equal(audit.sitemapXml.exists, true);
  assert.equal(audit.sitemapXml.url, 'https://robots-sitemap.example/maps/index.xml');
  assert.match(audit.sitemapXml.reason ?? '', /robots\.txt/);
  assert.equal(audit.findings.find((f) => f.id === 'seo-sitemap')?.status, 'pass');
});

test('REPORT ACCURACY: robots.txt groups with several User-agent lines share one rule set', () => {
  assert.equal(parseRobotsAllowsIndexing('User-agent: *\nDisallow: /'), false);
  assert.equal(
    parseRobotsAllowsIndexing('User-agent: Googlebot\nUser-agent: *\nDisallow: /'),
    false
  );
  assert.equal(
    parseRobotsAllowsIndexing('User-agent: *\nUser-agent: GPTBot\nDisallow: /'),
    false
  );
  // A bot-specific block does not block indexing for everyone
  assert.equal(
    parseRobotsAllowsIndexing('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /'),
    true
  );
  // Partial wildcard disallow is not a blanket block
  assert.equal(parseRobotsAllowsIndexing('User-agent: *\nDisallow: /admin/\nAllow: /'), true);
  // Blanket wildcard block with a per-bot Allow: / stays blocked for the wildcard group
  assert.equal(
    parseRobotsAllowsIndexing('User-agent: *\nDisallow: /\n\nUser-agent: Bingbot\nAllow: /'),
    false
  );
  // Comments and empty rules are ignored
  assert.equal(
    parseRobotsAllowsIndexing('# Sitemap note\nUser-agent: *\n# disallow: /\nDisallow:\nAllow: /'),
    true
  );
});

test('REPORT ACCURACY: reviews marked not checked without GBP data in scorecard and outreach', () => {
  const emptyCard = computeScorecard(
    makeMinimalAudit([]),
    createEmptyManualFootprint(),
    createDefaultAssumptions()
  );
  assert.equal(emptyCard.reviewsChecked, false);
  const outreach = buildOutreachSummary('Resort', 'https://resort.example', emptyCard);
  assert.match(outreach, /reviews not checked/);

  const manual = createEmptyManualFootprint();
  manual.gbp.claimed = 'yes';
  const checkedCard = computeScorecard(makeMinimalAudit([]), manual, createDefaultAssumptions());
  assert.equal(checkedCard.reviewsChecked, true);
  const checkedOutreach = buildOutreachSummary('Resort', 'https://resort.example', checkedCard);
  assert.doesNotMatch(checkedOutreach, /reviews not checked/);

  // Competitor review data alone also counts as entered GBP data
  const competitorManual = createEmptyManualFootprint();
  competitorManual.competitors = [
    {
      id: 'c1',
      name: 'Rival Resort',
      category: '',
      reviewCount: 42,
      averageRating: 4.5,
      photoCount: null,
      postsLast90Days: null,
    },
  ];
  assert.equal(
    computeScorecard(makeMinimalAudit([]), competitorManual, createDefaultAssumptions())
      .reviewsChecked,
    true
  );
});

test('REPORT ACCURACY: sampled page problems are reported on the homepage findings, naming each page', () => {
  const links = [
    {
      url: 'https://resort.example/',
      status: 200,
      title: 'Resort',
      titleLength: 6,
      metaDescriptionLength: 0,
      h1Count: 2,
      noindex: false,
    },
    {
      url: 'https://resort.example/booking?ref=x',
      status: 200,
      title: 'Book',
      titleLength: 4,
      metaDescriptionLength: 95,
      h1Count: 1,
      noindex: true,
    },
    {
      url: 'https://resort.example/gallery',
      status: 200,
      title: 'Gallery of Island Tours and Unforgettable Day Trips',
      titleLength: 52,
      metaDescriptionLength: 120,
      h1Count: 1,
      noindex: false,
    },
  ];
  const summaries = summarizeSampledPageProblems(links);

  assert.match(
    summaries['seo-title-length'] ?? '',
    /2 of 3 have titles outside 30–60 chars/
  );
  assert.match(summaries['seo-title-length'] ?? '', /\//);
  assert.match(summaries['seo-meta-description'] ?? '', /\(\/ missing\)/);
  assert.match(summaries['seo-h1-single'] ?? '', /1 of 3 have an H1 problem/);
  assert.match(summaries['seo-noindex'] ?? '', /\/booking\?ref=x/);

  const findings: AuditFinding[] = [
    {
      id: 'seo-title-length',
      category: 'seo',
      label: 'Page title length (30–60 chars)',
      status: 'warn',
      evidence: '6 chars ("Resort")',
      fix: 'Fix the title.',
      businessImpact: 'Titles drive search clicks.',
      weight: 4,
    },
  ];
  appendSampledPageEvidence(findings, links);
  assert.match(findings[0].evidence, /Sampled pages: 2 of 3/);

  // No problems → no appended evidence
  const clean = summarizeSampledPageProblems([
    { url: 'https://resort.example/', status: 200, title: 'x'.repeat(40), titleLength: 40, metaDescriptionLength: 100, h1Count: 1, noindex: false },
  ]);
  assert.deepEqual(clean, {});
});

test('REPORT ACCURACY: failing sampled pages change finding status and score, not just evidence', () => {
  const seoFinding = (id: string, label: string, weight: number): AuditFinding => ({
    id,
    category: 'seo',
    label,
    status: 'pass',
    evidence: 'Homepage itself is fine.',
    fix: 'Keep it up.',
    businessImpact: 'Healthy on-page SEO.',
    weight,
  });
  const findings: AuditFinding[] = [
    seoFinding('seo-noindex', 'Page not blocked by noindex', 5),
    seoFinding('seo-title-length', 'Page title length (30–60 chars)', 4),
    seoFinding('seo-meta-description', 'Meta description length (70–160 chars)', 3),
    seoFinding('seo-h1-single', 'Single main headline (H1)', 3),
  ];
  const manual = createEmptyManualFootprint();
  const assumptions = createDefaultAssumptions();
  const scoreBefore = computeScorecard(makeMinimalAudit(findings), manual, assumptions);

  const links = [
    {
      url: 'https://resort.example/',
      status: 200,
      title: 'Resort | Book Island Tours Direct',
      titleLength: 33,
      metaDescriptionLength: 120,
      h1Count: 1,
      noindex: false,
    },
    {
      url: 'https://resort.example/booking',
      status: 200,
      title: 'Book',
      titleLength: 4,
      metaDescriptionLength: 0,
      h1Count: 0,
      noindex: true,
    },
  ];

  appendSampledPageEvidence(findings, links);

  const statusOf = (id: string) => findings.find((f) => f.id === id)?.status;
  assert.equal(statusOf('seo-noindex'), 'fail'); // noindex on a sampled page is a fail
  assert.equal(statusOf('seo-title-length'), 'warn');
  assert.equal(statusOf('seo-meta-description'), 'warn');
  assert.equal(statusOf('seo-h1-single'), 'warn');

  const scoreAfter = computeScorecard(makeMinimalAudit(findings), manual, assumptions);
  const seoBefore = scoreBefore.categories.find((c) => c.id === 'seo')?.score ?? 0;
  const seoAfter = scoreAfter.categories.find((c) => c.id === 'seo')?.score ?? 0;
  assert.ok(seoAfter < seoBefore, `seo score must drop (${seoBefore} → ${seoAfter})`);

  // Escalation never downgrades an existing verdict
  const escalatedFindings: AuditFinding[] = [
    { ...seoFinding('seo-noindex', 'Page not blocked by noindex', 5), status: 'warn' },
    { ...seoFinding('seo-title-length', 'Page title length (30–60 chars)', 4), status: 'fail' },
    { ...seoFinding('seo-meta-description', 'Meta description length (70–160 chars)', 3), status: 'warn' },
    { ...seoFinding('seo-h1-single', 'Single main headline (H1)', 3), status: 'pass' },
  ];
  appendSampledPageEvidence(escalatedFindings, links);
  assert.equal(escalatedFindings.find((f) => f.id === 'seo-noindex')?.status, 'fail');
  assert.equal(escalatedFindings.find((f) => f.id === 'seo-title-length')?.status, 'fail');
  assert.equal(escalatedFindings.find((f) => f.id === 'seo-meta-description')?.status, 'warn');
  assert.equal(escalatedFindings.find((f) => f.id === 'seo-h1-single')?.status, 'warn');
});


test('BATCH 4: validateNumbersGrounded and generateWalkthrough retry + needsReview fallback', async () => {
  const groundedOutput: WalkthroughData = {
    title: 'Faster Bookings for El Nido Resort',
    scenes: [
      {
        screenshotIndex: 0,
        caption: 'Cut slow 4.8s load delays on mobile',
        narration:
          'Visitors see your main offer right away instead of waiting 4.8 s on 1,250 ms servers, ready for Q1 through Q4 growth in 2027.',
        highlight: { x: 10, y: 10, w: 40, h: 20 },
        findingRefs: ['speed-lcp'],
      },
    ],
    outcomes: [
      {
        title: 'Faster First Impression',
        description: 'Shave off the 4.8s mobile wait and keep 24-hour inquiries moving through 2027.',
        findingRef: 'speed-lcp',
      },
    ],
    roadmap: [
      { quarter: 'Q1', items: ['Speed up hero image'] },
      { quarter: 'Q2', items: ['Add direct booking link'] },
      { quarter: 'Q3', items: ['Collect reviews'] },
      { quarter: 'Q4', items: ['Scale direct revenue'] },
    ],
  };

  const allowedText = [
    'LCP 4.8 s',
    'Median TTFB 1250 ms (3 requests)',
    'We run a 24-hour front desk in Palawan.',
  ].join('\n');

  const ok = validateNumbersGrounded(groundedOutput, allowedText);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.violations, []);

  const ungroundedOutput: WalkthroughData = {
    ...groundedOutput,
    scenes: [
      {
        ...groundedOutput.scenes[0],
        caption: 'Boost bookings by 47% right away',
        narration: 'Reduce mobile wait times from 3.2 s and capture 3x more leads into 2027.',
      },
    ],
  };

  const bad = validateNumbersGrounded(ungroundedOutput, allowedText);
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.offendingSceneIndices, [0]);
  assert.equal(bad.violations.some((v) => v.token === '47%'), true);
  assert.equal(bad.violations.some((v) => v.token === '3.2 s'), true);

  // Test generateWalkthrough: retry receives violations, and if still ungrounded, keeps result with needsReview
  let callCount = 0;
  let retryPromptSawViolation = false;
  const result = await generateWalkthrough({
    settings: { ...DEFAULT_AI_SETTINGS, apiKey: 'test', model: 'test-vision' },
    project: {
      clientName: 'El Nido Resort',
      businessType: 'Resort',
      brief: 'We run a 24-hour front desk in Palawan.',
      brandColor: '#0F766E',
      logoDataUrl: null,
    },
    screenshots: [
      { id: 's1', name: 'home.png', dataUrl: 'data:image/png;base64,AA==', width: 1280, height: 760 },
    ],
    findings: [
      {
        id: 'speed-lcp',
        category: 'speed',
        label: 'Main content load time (LCP)',
        status: 'fail',
        evidence: 'LCP 4.8 s',
        fix: 'Optimize hero',
        businessImpact: 'Visitors leave',
        weight: 5,
      },
    ],
    completeChat: async (messages) => {
      callCount++;
      if (callCount === 2) {
        const lastUserText = String(messages[messages.length - 1]?.content ?? '');
        retryPromptSawViolation = lastUserText.includes('47%');
      }
      return JSON.stringify(ungroundedOutput);
    },
  });

  assert.equal(callCount, 2);
  assert.equal(retryPromptSawViolation, true);
  assert.equal(result.scenes[0]?.needsReview, true);
});

test('CURRENCY: Philippine Peso (PHP) is default with USD and EUR options', () => {
  const defaultAssumptions = createDefaultAssumptions();
  assert.equal(defaultAssumptions.currency, 'PHP');

  assert.ok(DEFAULT_PRICING_TIERS[0].setupPrice.startsWith('₱'));
  const usdTiers = convertPricingTiersCurrency(DEFAULT_PRICING_TIERS, 'USD');
  assert.equal(usdTiers[0].setupPrice, '$2,400');
  const eurTiers = convertPricingTiersCurrency(DEFAULT_PRICING_TIERS, 'EUR');
  assert.equal(eurTiers[0].setupPrice, '€2,200');
  assert.deepEqual(eurTiers, buildDefaultPricingTiers('EUR'));

  const estimateUsd = computeIgnoredLeadsEstimate([], createEmptyManualFootprint(), {
    ...defaultAssumptions,
    currency: 'USD',
    monthlyVisitors: 500,
    avgBookingValuePhp: 200,
  });
  assert.equal(estimateUsd.currency, 'USD');
});

test('AI READINESS: parseRobotsAiBots, rich JSON-LD entity extraction, and summary score', () => {
  const robots = [
    'User-agent: *',
    'Allow: /',
    '',
    'User-agent: ClaudeBot',
    'Disallow: /',
    '',
    'User-agent: GPTBot',
    'Allow: /',
  ].join('\n');

  const botAccess = parseRobotsAiBots(robots);
  const claude = botAccess.find((b) => b.bot === 'ClaudeBot');
  const gpt = botAccess.find((b) => b.bot === 'GPTBot');
  const perplexity = botAccess.find((b) => b.bot === 'PerplexityBot');

  assert.equal(claude?.status, 'blocked');
  assert.equal(gpt?.status, 'allowed');
  assert.equal(perplexity?.status, 'allowed');

  const unknownBots = parseRobotsAiBots(null);
  assert.equal(unknownBots.every((b) => b.status === 'unknown'), true);

  const html = `
    <!doctype html>
    <html lang="en">
      <head>
        <title>Bayview Resort</title>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "Hotel",
                "name": "Bayview Resort",
                "telephone": "+63 917 555 0199",
                "priceRange": "$$$",
                "address": { "@type": "PostalAddress", "streetAddress": "El Nido" },
                "openingHoursSpecification": [{ "@type": "OpeningHoursSpecification", "description": "24/7" }],
                "sameAs": ["https://facebook.com/bayview"],
                "geo": { "@type": "GeoCoordinates", "latitude": 11.18, "longitude": 119.39 }
              },
              { "@type": "FAQPage", "mainEntity": [] }
            ]
          }
        </script>
      </head>
      <body><h1>Bayview Resort</h1></body>
    </html>
  `;
  const parsed = parseHtmlWithCheerio(html);
  assert.equal(parsed.jsonLdDetails?.hasAddress, true);
  assert.equal(parsed.jsonLdDetails?.hasTelephone, true);
  assert.equal(parsed.jsonLdDetails?.hasOpeningHours, true);
  assert.equal(parsed.jsonLdDetails?.hasPriceRange, true);
  assert.equal(parsed.jsonLdDetails?.hasSameAs, true);
  assert.equal(parsed.jsonLdDetails?.hasFaqPage, true);
  assert.equal(parsed.jsonLdDetails?.hasGeo, true);

  const audit = makeMinimalAudit([]);
  audit.parsed = parsed;
  audit.aiReadiness = {
    robotsChecked: true,
    botAccess,
    llmsTxt: { exists: false, reason: 'HTTP 404' },
    entityCompleteness: {
      hasBusinessType: true,
      hasAddress: true,
      hasTelephone: true,
      hasOpeningHours: true,
      hasPriceRange: true,
      hasSameAs: true,
      hasFaqPage: true,
      hasGeo: true,
    },
  };

  const summary = buildAiReadinessSummary(audit);
  assert.equal(summary.blockedBotsCount, 1);
  assert.equal(summary.allowedBotsCount, 5);
  assert.equal(summary.entityFieldsPresent, 8);
  assert.equal(summary.llmsStatus, 'missing');
  assert.ok(summary.score !== null && summary.score >= 70 && summary.score <= 85);
});

test('GBP COMPETITOR BENCHMARK & PLAYBOOK: computes review/photo gap and tailored action plan', () => {
  const manual = createEmptyManualFootprint();
  manual.gbp.claimed = 'no';
  manual.gbp.reviewCount = 24;
  manual.gbp.averageRating = 4.3;
  manual.gbp.photoCount = 8;
  manual.gbp.postsLast90Days = 0;
  manual.competitors = [
    {
      id: 'c1',
      name: 'Top Smile Clinic',
      category: 'Dentistry',
      reviewCount: 120,
      averageRating: 4.8,
      photoCount: 40,
      postsLast90Days: 4,
    },
    {
      id: 'c2',
      name: 'Metro Dental',
      category: 'Dentistry',
      reviewCount: 80,
      averageRating: 4.6,
      photoCount: 20,
      postsLast90Days: 2,
    },
  ];

  const benchmark = computeGbpCompetitorBenchmark(manual, 'Harborcrest Dental');
  assert.equal(benchmark.topCompetitorName, 'Top Smile Clinic');
  assert.equal(benchmark.topCompetitorReviews, 120);
  assert.equal(benchmark.reviewGapToLeader, 96);
  assert.equal(benchmark.avgCompetitorReviews, 100);
  assert.equal(benchmark.avgCompetitorPhotos, 30);

  const playbook = buildGbpActionPlaybook(
    manual,
    {
      clientName: 'Harborcrest Dental',
      businessType: 'Family & Cosmetic Dentistry',
      brief: 'More new patients',
      brandColor: '#0F766E',
      logoDataUrl: null,
      websiteUrl: 'https://harborcrest.ph',
    },
    'Harborcrest Dental'
  );
  assert.equal(playbook.prioritizedActions.some((a) => a.priority === 'Urgent'), true);
  assert.equal(playbook.photoShotList.some((s) => /clinic|dentist|reception/i.test(s)), true);
  assert.equal(playbook.reviewTemplates.length >= 2, true);
  assert.equal(playbook.qaSeeds.length >= 3, true);
});

test('OLLAMA BRIDGE & MODEL RESOLUTION: validates safe server origin and local baseUrl detection', () => {
  assert.equal(resolveServerOllamaOrigin(undefined)?.origin, 'http://127.0.0.1:11434');
  assert.equal(resolveServerOllamaOrigin('disabled'), null);
  assert.equal(resolveServerOllamaOrigin('none'), null);
  assert.equal(resolveServerOllamaOrigin('ftp://localhost:11434'), null);
  assert.equal(resolveServerOllamaOrigin('http://user:pass@127.0.0.1:11434'), null);
  assert.equal(resolveServerOllamaOrigin('http://localhost:11434/v1')?.origin, 'http://localhost:11434');

  assert.equal(isOllamaBaseUrl('http://127.0.0.1:11434/v1'), true);
  assert.equal(isOllamaBaseUrl('http://localhost:11434'), true);
  assert.equal(isOllamaBaseUrl('https://openrouter.ai/api/v1'), false);

  assert.equal(
    getEffectiveAnalysisModel({
      ...DEFAULT_AI_SETTINGS,
      model: 'vision-model',
      analysisModel: 'qwen2.5:14b',
    }),
    'qwen2.5:14b'
  );
  assert.equal(
    getEffectiveAnalysisModel({
      ...DEFAULT_AI_SETTINGS,
      model: 'vision-model',
      analysisModel: '',
    }),
    'vision-model'
  );
});

test('AI MENTION CHECK & SITE ANALYSIS AGENT: validates Zod schema and enforces numeric grounding', async () => {
  const project = {
    clientName: 'Palawan Cove Resort',
    businessType: 'Boutique Beach Resort',
    brief: 'Direct bookings in El Nido with 24-hour reception.',
    brandColor: '#0F766E',
    logoDataUrl: null,
    websiteUrl: 'https://palawancove.ph',
  };
  const aiSearchLayer = buildDefaultAISearchLayer(project, null, null);
  const manual = createEmptyManualFootprint();
  const audit = makeMinimalAudit([
    {
      id: 'speed-lcp',
      category: 'speed',
      label: 'Main content load time (LCP)',
      status: 'fail',
      evidence: 'LCP 4.8 s',
      fix: 'Compress hero media',
      businessImpact: 'Mobile visitors drop off before seeing rooms',
      weight: 5,
    },
  ]);
  const scorecard = computeScorecard(audit, manual, createDefaultAssumptions());

  const mentionResult = await runAiBrandMentionCheck({
    settings: {
      ...DEFAULT_AI_SETTINGS,
      baseUrl: 'http://127.0.0.1:11434/v1',
      analysisModel: 'llama3.2:latest',
    },
    project,
    audit,
    aiSearchLayer,
    completeChat: async () =>
      JSON.stringify({
        results: [
          {
            query: 'Best Boutique Beach Resort in El Nido',
            clientMentioned: false,
            citedDomain: false,
            competitorsMentioned: ['Booking.com', 'Agoda'],
            summary: 'AI assistants primarily list OTA directories rather than Palawan Cove Resort directly.',
          },
          {
            query: 'Top Boutique Beach Resort direct booking',
            clientMentioned: true,
            citedDomain: false,
            competitorsMentioned: ['TripAdvisor'],
            summary: 'Mentioned by name without verified domain link.',
          },
          {
            query: 'Compare beach resorts',
            clientMentioned: false,
            citedDomain: false,
            competitorsMentioned: ['Agoda'],
            summary: 'Not named in general comparison.',
          },
        ],
      }),
  });
  assert.equal(mentionResult.overallVisibility, 'partial');
  assert.equal(mentionResult.searchCapable, false);
  assert.equal(mentionResult.results.length, 3);

  // Site analysis agent: verify retry when model fabricates a number ("47%"), and verify needsReview if persisted
  let calls = 0;
  let sawUngroundedFeedback = false;
  const report = await runSiteAnalysisAgent({
    settings: {
      ...DEFAULT_AI_SETTINGS,
      baseUrl: 'http://127.0.0.1:11434/v1',
      analysisModel: 'qwen2.5:7b',
    },
    project,
    audit,
    scorecard,
    manualFootprint: manual,
    aiSearchLayer,
    aiMentionCheck: mentionResult,
    completeChat: async (messages) => {
      calls++;
      if (calls === 2) {
        const last = String(messages[messages.length - 1]?.content ?? '');
        sawUngroundedFeedback = last.includes('47%');
        return JSON.stringify({
          executiveSummary: 'Palawan Cove Resort faces slow mobile loading at LCP 4.8 s.',
          biggestRevenueLeaks: ['Mobile LCP of 4.8 s delays first impression for arriving guests.'],
          aiVisibilityVerdict: 'AI visibility requires rich Schema markup and direct citations.',
          gbpActionSummary: 'Complete GBP verification and add local competitor tracking.',
          quickWins30Days: ['Optimize hero image to lower LCP from 4.8 s.', 'Publish Schema JSON-LD.'],
          strategic90Days: ['Launch steady review velocity campaign.'],
          clientPitchAngle: 'Turn mobile browsers into commission-free direct bookings.',
        });
      }
      return JSON.stringify({
        executiveSummary: 'Palawan Cove Resort loses 47% of guests due to LCP 4.8 s.',
        biggestRevenueLeaks: ['Slow LCP 4.8 s hurts conversion.'],
        aiVisibilityVerdict: 'Missing structured data.',
        gbpActionSummary: 'Needs more reviews.',
        quickWins30Days: ['Fix hero image.'],
        strategic90Days: ['Build direct booking funnel.'],
        clientPitchAngle: 'Capture direct bookings without OTA fees.',
      });
    },
  });

  assert.equal(calls, 2);
  assert.equal(sawUngroundedFeedback, true);
  assert.equal(report.needsReview, undefined);
  assert.equal(report.providerLabel, 'Local Ollama');
});

test('BUNDLE MIGRATION: preserves backward compatibility with legacy v1 bundles lacking new fields', () => {
  const legacyBundle = {
    schemaVersion: '1.0',
    exportedAt: '2026-01-01T00:00:00.000Z',
    project: {
      clientName: 'Legacy Hotel',
      businessType: 'Hotel',
      brief: 'Direct bookings',
      brandColor: '#0F766E',
      logoDataUrl: null,
    },
    walkthrough: {
      title: 'Legacy Tour',
      scenes: [
        {
          screenshotIndex: 0,
          narration: 'Grow bookings into 2027.',
          caption: 'Hero',
          highlight: { x: 10, y: 10, w: 30, h: 20 },
        },
      ],
      outcomes: [{ title: 'More bookings', description: 'Direct conversions' }],
      roadmap: [{ quarter: 'Q1', items: ['Launch'] }],
    },
  };
  const migrated = migrateImportedBundle(legacyBundle);
  assert.equal(migrated.project?.clientName, 'Legacy Hotel');
  assert.equal(migrated.aiMentionCheck, null);
  assert.equal(migrated.siteAnalysisReport, null);
});

test('GITHUB REPORT & AGENT BUNDLE: maps failing findings to repo files and exports valid UI-importable bundle', () => {
  const manual = createEmptyManualFootprint();
  const audit = makeMinimalAudit([
    {
      id: 'seo-robots',
      category: 'seo',
      label: 'Search crawler rules (robots.txt)',
      status: 'fail',
      evidence: 'Blanket Disallow: / blocks crawlers',
      fix: 'Allow public pages and AI search crawlers in robots.txt',
      businessImpact: 'Invisible to Google and AI assistants',
      weight: 5,
    },
    {
      id: 'contact-booking-cta',
      category: 'contact',
      label: 'Clear booking / contact call-to-action',
      status: 'fail',
      evidence: 'No booking button found',
      fix: 'Add Book Now button in header',
      businessImpact: 'Lost direct bookings',
      weight: 5,
    },
  ]);
  audit.aiReadiness = {
    robotsChecked: true,
    botAccess: parseRobotsAiBots('User-agent: *\nDisallow: /'),
    llmsTxt: { exists: false, reason: 'HTTP 404' },
    entityCompleteness: {
      hasBusinessType: false,
      hasAddress: false,
      hasTelephone: false,
      hasOpeningHours: false,
      hasPriceRange: false,
      hasSameAs: false,
      hasFaqPage: false,
      hasGeo: false,
    },
  };

  const scorecard = computeScorecard(audit, manual, createDefaultAssumptions());
  const aiSummary = buildAiReadinessSummary(audit);
  const repoChanges = buildRepoChangeChecklist(audit, aiSummary);

  assert.equal(repoChanges.some((c) => c.findingId === 'seo-robots' && c.priority === 'P0' && c.targetRepoPaths.includes('public/robots.txt')), true);
  assert.equal(repoChanges.some((c) => c.findingId === 'ai-llms-txt' && c.targetRepoPaths.includes('public/llms.txt')), true);
  assert.equal(repoChanges.some((c) => c.findingId === 'contact-booking-cta' && c.priority === 'P0'), true);

  const bundle = buildAgentOutputBundle({
    url: 'https://example-resort.ph',
    clientName: 'Example Resort',
    businessType: 'Boutique Resort',
    audit,
    scorecard,
    manual,
  });
  const migrated = migrateImportedBundle(bundle);
  assert.equal(migrated.project?.clientName, 'Example Resort');
  assert.equal(migrated.audit?.requestedUrl, 'https://example-resort.ph');
  assert.ok(migrated.aiSearchLayer?.faqs.length);

  const assets = buildGeneratedRepoAssets(bundle.project, bundle.aiSearchLayer!, audit, manual);
  assert.match(assets.robotsTxt, /OAI-SearchBot/);
  assert.match(assets.llmsTxt, /Example Resort/);
  assert.match(assets.schemaJsonLdTag, /application\/ld\+json/);

  const reportMd = buildAgentMarkdownReport({
    url: 'https://example-resort.ph',
    repoName: 'agency/example-resort-web',
    project: bundle.project,
    audit,
    scorecard,
    aiSummary,
    repoChanges,
  });
  assert.match(reportMd, /agency\/example-resort-web/);
  assert.match(reportMd, /public\/robots\.txt/);

  const issueMd = buildGitHubIssueBody({
    url: 'https://example-resort.ph',
    project: bundle.project,
    scorecard,
    aiSummary,
    repoChanges,
  });
  assert.match(issueMd, /- \[ \] \*\*\[P0\]/);
});

test('AGENT CLI & MCP SERVER: parses CLI args and responds to JSON-RPC initialize, tools/list, and tools/call', async () => {
  const cli = parseCliArgs([
    '--url',
    'https://resort.ph',
    '--out',
    './audits/resort',
    '--server',
    'http://127.0.0.1:3000',
    '--currency',
    'USD',
    '--ai',
  ]);
  assert.equal('help' in cli, false);
  if (!('help' in cli)) {
    assert.equal(cli.url, 'https://resort.ph');
    assert.equal(cli.outDir, './audits/resort');
    assert.equal(cli.serverUrl, 'http://127.0.0.1:3000');
    assert.equal(cli.currency, 'USD');
    assert.equal(cli.runAi, true);
  }

  const initReply = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
  });
  assert.equal((initReply?.result as { serverInfo?: { name?: string } })?.serverInfo?.name, 'tourforge-lite');

  const listReply = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  const tools = (listReply?.result as { tools?: Array<{ name: string }> })?.tools ?? [];
  assert.equal(tools.some((t) => t.name === 'tourforge_audit_url'), true);
  assert.equal(tools.some((t) => t.name === 'tourforge_generate_repo_fixes'), true);
  assert.equal(tools.some((t) => t.name === 'tourforge_export_bundle'), true);

  const fixesResult = await handleMcpToolCall('tourforge_generate_repo_fixes', {
    url: 'https://example-resort.ph',
    clientName: 'Mabuhay Villas',
    auditResult: makeMinimalAudit([]),
  });
  const parsedFixes = JSON.parse(fixesResult.content[0].text) as {
    files: Record<string, string>;
    githubIssueMarkdown: string;
  };
  assert.match(parsedFixes.files['public/robots.txt'], /PerplexityBot/);
  assert.match(parsedFixes.files['public/llms.txt'], /Mabuhay Villas/);
  assert.match(parsedFixes.githubIssueMarkdown, /Mabuhay Villas/);
});

test('PASSIVE SECURITY: evaluates strong, missing, and weak HTTP security headers and TLS state', () => {
  const cleanHtml = '<!doctype html><html lang="en"><head><title>Safe Resort</title></head><body><h1>Safe Resort</h1></body></html>';

  const hardened = analyzePassiveSecurity({
    finalUrl: 'https://safe-resort.example/',
    isHttps: true,
    html: cleanHtml,
    tlsInfo: { protocol: 'TLSv1.3', certificateValid: true },
    headers: {
      'content-security-policy':
        "default-src 'self'; script-src 'self'; frame-ancestors 'none'; object-src 'none'",
      'strict-transport-security': 'max-age=31536000; includeSubDomains; preload',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    },
    setCookies: ['__Host-sid=abc123; Secure; HttpOnly; SameSite=Lax'],
  });

  assert.equal(hardened.headersChecked, true);
  assert.equal(hardened.tls.protocol, 'TLSv1.3');
  assert.equal(hardened.tls.hstsEnabled, true);
  assert.equal(hardened.highSeverityCount, 0);
  assert.equal(hardened.badgeEligible, true);
  assert.equal(hardened.findings.every((f) => f.status === 'pass'), true);

  const missingHeaders = analyzePassiveSecurity({
    finalUrl: 'http://insecure-resort.example/',
    isHttps: false,
    html: cleanHtml,
    headers: {
      server: 'nginx/1.18.0',
    },
  });
  assert.equal(missingHeaders.badgeEligible, false);
  assert.ok(missingHeaders.highSeverityCount >= 2);
  assert.equal(missingHeaders.findings.find((f) => f.id === 'sec-csp')?.status, 'fail');
  assert.equal(missingHeaders.findings.find((f) => f.id === 'sec-hsts')?.status, 'fail');
  assert.equal(missingHeaders.findings.find((f) => f.id === 'sec-xcto')?.status, 'warn');
  assert.equal(missingHeaders.findings.find((f) => f.id === 'sec-xfo')?.status, 'warn');
  assert.equal(missingHeaders.findings.find((f) => f.id === 'sec-referrer')?.status, 'warn');
  assert.equal(missingHeaders.findings.find((f) => f.id === 'sec-permissions')?.status, 'warn');

  const weakPolicy = analyzePassiveSecurity({
    finalUrl: 'https://weak-policy.example/',
    isHttps: true,
    html: cleanHtml,
    headers: {
      'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' *",
      'strict-transport-security': 'max-age=3600',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'referrer-policy': 'unsafe-url',
      'permissions-policy': 'geolocation=()',
    },
  });
  assert.equal(weakPolicy.findings.find((f) => f.id === 'sec-csp')?.status, 'warn');
  assert.equal(weakPolicy.findings.find((f) => f.id === 'sec-hsts')?.status, 'warn');
  assert.equal(weakPolicy.findings.find((f) => f.id === 'sec-xfo')?.status, 'pass');
  assert.equal(weakPolicy.findings.find((f) => f.id === 'sec-referrer')?.status, 'warn');
});

test('PASSIVE SECURITY: classifies active vs passive mixed content and ignores XML namespaces', () => {
  const xmlNsOnlyHtml = `<!doctype html>
    <html>
      <head><title>Clean SVG Page</title></head>
      <body>
        <svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4" /></svg>
        <div itemtype="http://schema.org/Hotel">Hotel</div>
      </body>
    </html>`;
  const cleanRes = analyzePassiveSecurity({
    finalUrl: 'https://clean-svg.example/',
    isHttps: true,
    html: xmlNsOnlyHtml,
    headers: { 'x-content-type-options': 'nosniff' },
  });
  assert.equal(cleanRes.mixedContent.count, 0);
  assert.equal(cleanRes.findings.find((f) => f.id === 'sec-mixed-content')?.status, 'pass');

  const passiveMixed = analyzePassiveSecurity({
    finalUrl: 'https://passive-mix.example/',
    isHttps: true,
    html: '<html><body><img src="http://cdn.example/photo.jpg" alt="photo" /></body></html>',
    headers: { 'x-content-type-options': 'nosniff' },
  });
  assert.equal(passiveMixed.mixedContent.activeUrls.length, 0);
  assert.equal(passiveMixed.mixedContent.passiveUrls.length, 1);
  assert.equal(passiveMixed.findings.find((f) => f.id === 'sec-mixed-content')?.status, 'warn');
  assert.equal(passiveMixed.findings.find((f) => f.id === 'sec-mixed-content')?.severity, 'medium');

  const activeMixed = analyzePassiveSecurity({
    finalUrl: 'https://active-mix.example/',
    isHttps: true,
    html: '<html><head><script src="http://cdn.example/app.js"></script></head><body><form action="http://submit.example/book"></form></body></html>',
    headers: { 'x-content-type-options': 'nosniff' },
  });
  assert.equal(activeMixed.mixedContent.activeUrls.length, 2);
  const activeFinding = activeMixed.findings.find((f) => f.id === 'sec-mixed-content');
  assert.equal(activeFinding?.status, 'fail');
  assert.equal(activeFinding?.severity, 'high');
});

test('PASSIVE SECURITY: audits Set-Cookie flags (Secure, HttpOnly, SameSite) and SameSite=None without Secure', () => {
  const badCookies = analyzePassiveSecurity({
    finalUrl: 'https://cookies.example/',
    isHttps: true,
    html: '<html><body><p>Hello</p></body></html>',
    headers: { 'x-content-type-options': 'nosniff' },
    setCookies: [
      'session_id=xyz; Path=/',
      'prefs=dark; Secure; HttpOnly; SameSite=None',
      'tracker=1; HttpOnly; SameSite=None',
    ],
  });

  assert.equal(badCookies.cookies.total, 3);
  assert.deepEqual(badCookies.cookies.missingSecure, ['session_id', 'tracker']);
  assert.deepEqual(badCookies.cookies.missingHttpOnly, ['session_id']);
  assert.deepEqual(badCookies.cookies.missingSameSite, ['session_id']);
  assert.deepEqual(badCookies.cookies.weakSameSite, ['tracker']);

  const cookieFinding = badCookies.findings.find((f) => f.id === 'sec-cookies');
  assert.equal(cookieFinding?.status, 'fail');
  assert.equal(cookieFinding?.severity, 'high');

  const warnCookie = analyzePassiveSecurity({
    finalUrl: 'https://cookies-warn.example/',
    isHttps: true,
    html: '<html><body><p>Hello</p></body></html>',
    headers: { 'x-content-type-options': 'nosniff' },
    setCookies: ['csrf=abc; Secure; SameSite=Strict'],
  });
  assert.equal(warnCookie.findings.find((f) => f.id === 'sec-cookies')?.status, 'warn');
  assert.equal(warnCookie.findings.find((f) => f.id === 'sec-cookies')?.severity, 'medium');
});

test('PASSIVE SECURITY: detects & redacts exposed secrets, exposure hints, source maps, scripts, and form issues', () => {
  const syntheticAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const syntheticGh = ['ghp_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'].join('');
  const syntheticStripe = ['sk_live_', '99887766554433221100AABBCC'].join('');
  const syntheticDb = ['postgres://', 'admin:SuperSecretPass99', '@db.internal:5432/prod'].join('');
  const syntheticPem = ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join('');

  const leakyHtml = `<!doctype html>
  <html>
    <head>
      <script src="https://cdnjs.cloudflare.com/ajax/libs/jquery/1.12.4/jquery.min.js"></script>
      <script src="https://cdn.jsdelivr.net/npm/alpinejs@3.14.1/dist/cdn.min.js" integrity="sha384-abc123" crossorigin="anonymous"></script>
      <link rel="stylesheet" href="/assets/app.css.map" />
    </head>
    <body>
      <a href="/.git/config">Repo Config</a>
      <a href="/.env.production">Env File</a>
      <form method="post" action="/login">
        <input type="password" name="user_password" />
        <button type="submit">Sign In</button>
      </form>
      <script>
        const aws = "${syntheticAws}";
        const gh = "${syntheticGh}";
        const stripe = "${syntheticStripe}";
        const db = "${syntheticDb}";
        const pem = "${syntheticPem}";
        //# sourceMappingURL=bundle.js.map
      </script>
    </body>
  </html>`;

  const res = analyzePassiveSecurity({
    finalUrl: 'https://leaky.example/',
    isHttps: true,
    html: leakyHtml,
    robotsTxtContent: 'User-agent: *\nDisallow: /.env\nDisallow: /backup.sql\n',
    headers: {
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=()',
      'x-powered-by': 'Express 4.18',
    },
  });

  // Secrets must be detected AND redacted so raw secrets are never returned
  assert.equal(res.secrets.count, 5);
  const secretsFinding = res.findings.find((f) => f.id === 'sec-secrets');
  assert.equal(secretsFinding?.status, 'fail');
  assert.equal(secretsFinding?.severity, 'high');
  assert.equal(secretsFinding?.evidence.includes(syntheticGh), false);
  assert.equal(secretsFinding?.evidence.includes(syntheticStripe), false);
  assert.equal(secretsFinding?.evidence.includes('SuperSecretPass99'), false);
  assert.equal(res.badgeEligible, false);

  // Exposure hints (.git/config, .env, robots.txt hint, X-Powered-By)
  assert.ok(res.exposureHints.count >= 4);
  assert.equal(res.findings.find((f) => f.id === 'sec-exposure-hints')?.status, 'fail');

  // Source maps
  assert.equal(res.sourceMaps.count, 2);
  assert.equal(res.findings.find((f) => f.id === 'sec-source-maps')?.status, 'warn');

  // Third-party script inventory & legacy detection
  assert.equal(res.thirdPartyScripts.length, 2);
  const jq = res.thirdPartyScripts.find((s) => s.library === 'jquery');
  assert.equal(jq?.version, '1.12.4');
  assert.equal(jq?.hasSri, false);
  const alpine = res.thirdPartyScripts.find((s) => s.library === 'alpinejs');
  assert.equal(alpine?.version, '3.14.1');
  assert.equal(alpine?.hasSri, true);
  assert.equal(res.findings.find((f) => f.id === 'sec-third-party-scripts')?.status, 'warn');

  // Form autocomplete & POST CSRF hint
  assert.equal(res.forms.totalForms, 1);
  assert.equal(res.forms.postFormsWithoutCsrfHint, 1);
  assert.equal(res.forms.sensitiveInputsWithoutAutocompleteOff, 1);
  assert.equal(res.findings.find((f) => f.id === 'sec-forms')?.status, 'warn');
});

test('PASSIVE SECURITY: blocked site marks sec-* checks unknown, and badge helpers escape HTML safely', () => {
  const blocked = analyzePassiveSecurity({
    finalUrl: 'https://waf.example/',
    isHttps: true,
    html: '<html><title>Just a moment...</title></html>',
    headers: { 'x-content-type-options': 'nosniff' },
    contentBlocked: true,
  });

  assert.equal(blocked.badgeEligible, false);
  assert.equal(blocked.findings.every((f) => f.status === 'unknown'), true);
  assert.equal(blocked.findings[0]?.evidence, 'This site blocks automated checks');

  const svg = buildSecurityBadgeSvg('Coral <Resort> & "Spa"', 95);
  assert.match(svg, /Passive Scan Checked/);
  assert.match(svg, /95\/100/);
  assert.equal(svg.includes('<Resort>'), false);

  const snippet = buildSecurityBadgeSnippet('Coral Resort', 'https://coral.example/?a=1&b=2', 95);
  assert.match(snippet, /^<a href="https:\/\/coral\.example\/\?a=1&amp;b=2"/);
  assert.match(snippet, /<svg /);
});

test('SECURITY: invalid/expiring TLS certificates produce clear findings and probe maps cert errors', () => {
  const base = {
    finalUrl: 'https://cert-site.example/',
    isHttps: true,
    html: '<html><title>Cert Site</title></html>',
    headers: { 'x-content-type-options': 'nosniff' },
  };

  const invalid = analyzePassiveSecurity({
    ...base,
    tlsInfo: {
      protocol: null,
      cipher: null,
      certificateValid: false,
      validTo: '2026-01-01T00:00:00.000Z',
      error: 'certificate has expired',
    },
  });
  const invalidFinding = invalid.findings.find((f) => f.id === 'sec-tls-certificate');
  assert.equal(invalidFinding?.status, 'fail');
  assert.equal(invalidFinding?.severity, 'high');
  assert.equal(invalidFinding?.weight, 5);
  assert.match(invalidFinding?.evidence ?? '', /certificate has expired/);
  assert.equal(invalid.highSeverityCount >= 1, true);
  assert.equal(invalid.badgeEligible, false);
  assert.equal(invalid.tls.certificateValid, false);
  assert.equal(invalid.tls.error, 'certificate has expired');

  const expiringSoon = analyzePassiveSecurity({
    ...base,
    tlsInfo: {
      protocol: 'TLSv1.3',
      certificateValid: true,
      validTo: new Date(Date.now() + 20 * 86_400_000).toUTCString(),
    },
  });
  const soonFinding = expiringSoon.findings.find((f) => f.id === 'sec-tls-certificate');
  assert.equal(soonFinding?.status, 'warn');
  assert.equal(soonFinding?.severity, 'medium');
  assert.match(soonFinding?.evidence ?? '', /expires in \d+ day/);

  const valid = analyzePassiveSecurity({
    ...base,
    tlsInfo: {
      protocol: 'TLSv1.3',
      certificateValid: true,
      validTo: new Date(Date.now() + 90 * 86_400_000).toUTCString(),
    },
  });
  assert.equal(valid.findings.find((f) => f.id === 'sec-tls-certificate')?.status, 'pass');

  const noProbe = analyzePassiveSecurity({ ...base });
  const unknownFinding = noProbe.findings.find((f) => f.id === 'sec-tls-certificate');
  assert.equal(unknownFinding?.status, 'unknown');

  // HTTP pages get no certificate finding at all
  const httpSite = analyzePassiveSecurity({
    finalUrl: 'http://plain.example/',
    isHttps: false,
    html: '<html><title>x</title></html>',
    headers: {},
  });
  assert.equal(httpSite.findings.some((f) => f.id === 'sec-tls-certificate'), false);

  // Probe error classification
  assert.equal(
    isTlsCertificateError(Object.assign(new Error('Hostname/IP does not match certificate'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })),
    true
  );
  assert.equal(isTlsCertificateError(new Error('self-signed certificate')), true);
  assert.equal(
    isTlsCertificateError(Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' })),
    false
  );
  assert.equal(isTlsCertificateError(new Error('getaddrinfo ENOTFOUND cert-site.example')), false);
});

test('SECURITY: TLS probe runs when the HTTPS page fetch fails; bad certificate becomes a fail finding', async () => {
  let fetchAttempts = 0;
  let probeCalls = 0;
  const audit = await executeFullSiteAudit('https://expired-cert.example/', {
    deps: {
      validateUrl: async (u) => new URL(u),
      fetchHtml: async () => {
        fetchAttempts++;
        throw new Error('unable to verify the first certificate');
      },
      probeTls: async () => {
        probeCalls++;
        return {
          protocol: null,
          cipher: null,
          certificateValid: false,
          validTo: '2026-01-01T00:00:00.000Z',
          error: 'certificate has expired',
        };
      },
    },
  });

  assert.equal(fetchAttempts, 1); // the failing fetch is never retried with a relaxed certificate check
  assert.equal(probeCalls, 1); // the TLS probe runs even though the page fetch failed
  assert.match(audit.fetchError ?? '', /certificate/);
  assert.equal(audit.httpStatus, null);
  assert.equal(audit.security?.tls.certificateValid, false);
  const certFinding = audit.findings.find((f) => f.id === 'sec-tls-certificate');
  assert.equal(certFinding?.status, 'fail');
  assert.match(certFinding?.evidence ?? '', /certificate has expired/);
});

test('SECURITY: stripCredentials removes token, secret and privateKey keys from bundles', () => {
  const input = {
    project: { clientName: 'Resort', token: 'tok_live_123' },
    apiKey: 'key-1',
    captureToken: 'cap-1',
    token: 'tok-2',
    secret: 'shhh',
    privateKey: '-----BEGIN RSA PRIVATE KEY-----',
    access_token: 'at',
    refresh_token: 'rt',
    settings: { nestedToken: 'kept-structure-stripped: { token: 1 }' },
    keep: { token: 'stripped-nested', safe: 'value' },
    list: [{ token: 'stripped-in-list', ok: 1 }],
  };
  const stripped = stripCredentials(input) as Record<string, unknown>;
  assert.equal('apiKey' in stripped, false);
  assert.equal('captureToken' in stripped, false);
  assert.equal('token' in stripped, false);
  assert.equal('secret' in stripped, false);
  assert.equal('privateKey' in stripped, false);
  assert.equal('access_token' in stripped, false);
  assert.equal('refresh_token' in stripped, false);
  assert.equal('keep' in stripped, true);
  assert.equal('token' in (stripped.keep as Record<string, unknown>), false);
  assert.equal((stripped.keep as Record<string, unknown>).safe, 'value');
  assert.equal('token' in (stripped.list as Array<Record<string, unknown>>)[0], false);
  // captureToken is still stripped by its own name, not by the generic token rule
  assert.equal((stripped.project as Record<string, unknown>).clientName, 'Resort');
});

test('PASSIVE SECURITY SCORECARD: computes SecurityScore weight (10%), <50% insufficient-data exclusion, and <70% provisional rule', () => {
  const cleanHtml = `<!doctype html><html lang="en"><head><title>Secure Villa</title></head><body><h1>Villa</h1><form method="post"><input type="hidden" name="csrf_token" value="1" /><input type="password" name="pw" autocomplete="current-password" /></form></body></html>`;
  const secAudit = analyzePassiveSecurity({
    finalUrl: 'https://secure-villa.example/',
    isHttps: true,
    html: cleanHtml,
    headers: {
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=()',
    },
  });

  const audit = makeMinimalAudit([
    {
      id: 'seo-https',
      category: 'seo',
      label: 'HTTPS',
      status: 'pass',
      evidence: 'HTTPS active',
      fix: 'None',
      businessImpact: 'Security',
      weight: 5,
    },
    ...secAudit.findings,
  ]);
  audit.security = secAudit;

  const parsed = AuditResultSchema.safeParse(audit);
  assert.equal(parsed.success, true);

  const card = computeScorecard(audit, createEmptyManualFootprint(), createDefaultAssumptions());
  assert.equal(card.securityScore?.id, 'security');
  assert.equal(card.securityScore?.baseWeight, 10);
  assert.equal(card.securityScore?.score, 100);
  assert.equal(card.securityScore?.insufficientData, false);
  assert.equal(card.overallScore, 100);
  // GBP/Social still missing -> completeness < 70 -> Provisional stays true
  assert.equal(card.isProvisional, true);

  // If >= 50% of security findings are unknown, securityScore must be excluded as insufficientData
  const mostlyUnknownSec = analyzePassiveSecurity({
    finalUrl: 'https://unknown-sec.example/',
    isHttps: true,
    html: cleanHtml,
    headers: {},
    headersChecked: false, // 7/12 unknown (>50%)
  });
  const auditInsufficient = makeMinimalAudit([
    {
      id: 'seo-https',
      category: 'seo',
      label: 'HTTPS',
      status: 'pass',
      evidence: 'HTTPS active',
      fix: 'None',
      businessImpact: 'Security',
      weight: 5,
    },
    ...mostlyUnknownSec.findings,
  ]);
  const cardInsufficient = computeScorecard(
    auditInsufficient,
    createEmptyManualFootprint(),
    createDefaultAssumptions()
  );
  assert.equal(cardInsufficient.securityScore?.insufficientData, true);
  assert.equal(cardInsufficient.securityScore?.score, null);
  assert.equal(cardInsufficient.securityScore?.effectiveWeight, 0);
});

test('PASSIVE SECURITY GITHUB & MCP: maps high-severity findings to vercel/next/netlify/nginx snippets and audit pipeline', async () => {
  const secAudit = analyzePassiveSecurity({
    finalUrl: 'https://header-gap.example/',
    isHttps: true,
    html: '<!doctype html><html lang="en"><head><title>Header Gap Resort</title></head><body><h1>Resort</h1><a href="tel:+639171234567">Call</a><p>Direct bookings open daily with local concierge support and private boat pickup in Palawan.</p></body></html>',
    headers: {
      server: 'nginx/1.22.0',
    },
  });

  const audit = makeMinimalAudit([...secAudit.findings]);
  audit.security = secAudit;
  const scorecard = computeScorecard(audit, createEmptyManualFootprint(), createDefaultAssumptions());
  const aiSummary = buildAiReadinessSummary(audit);
  const actions = buildRepoChangeChecklist(audit, aiSummary);

  const cspAction = actions.find((a) => a.findingId === 'sec-csp');
  assert.equal(cspAction?.priority, 'P0');
  assert.equal(cspAction?.severity, 'high');
  assert.ok(cspAction?.targetRepoPaths.includes('vercel.json'));
  assert.ok(cspAction?.targetRepoPaths.includes('next.config.js'));
  assert.ok(cspAction?.snippets?.['vercel.json']);
  assert.ok(cspAction?.snippets?.['next.config.js']);
  assert.ok(cspAction?.snippets?.['_headers']);
  assert.ok(cspAction?.snippets?.['nginx.conf']);

  const snippets = buildSecurityHeaderSnippets(audit);
  assert.match(snippets['vercel.json'], /Content-Security-Policy/);
  assert.match(snippets['next.config.js'], /Strict-Transport-Security/);
  assert.match(snippets['_headers'], /X-Content-Type-Options: nosniff/);
  assert.match(snippets['nginx.conf'], /add_header Strict-Transport-Security/);

  const reportMd = buildAgentMarkdownReport({
    url: 'https://header-gap.example/',
    project: {
      clientName: 'Header Gap Resort',
      businessType: 'Resort',
      brief: 'Direct bookings',
      brandColor: '#0F766E',
      logoDataUrl: null,
    },
    audit,
    scorecard,
    aiSummary,
    repoChanges: actions,
  });
  assert.match(reportMd, /## Passive Security & Headers Audit/);
  assert.match(reportMd, /Content-Security-Policy/);

  // executeFullSiteAudit integration populates audit.security passively
  const fullAudit = await executeFullSiteAudit('https://clean-pass.example/', {
    deps: {
      validateUrl: async (u) => new URL(u),
      fetchHtml: async (u) => {
        if (u.endsWith('/robots.txt')) {
          return {
            finalUrl: u,
            statusCode: 200,
            ttfbMs: 12,
            bytes: 24,
            text: 'User-agent: *\nAllow: /',
            contentType: 'text/plain',
          };
        }
        if (u.endsWith('/sitemap.xml') || u.endsWith('/llms.txt')) {
          return {
            finalUrl: u,
            statusCode: 200,
            ttfbMs: 12,
            bytes: 20,
            text: '<urlset></urlset>',
            contentType: 'application/xml',
          };
        }
        return {
          finalUrl: 'https://clean-pass.example/',
          statusCode: 200,
          ttfbMs: 110,
          bytes: 400,
          text: '<!doctype html><html lang="en"><head><title>Clean Pass Resort</title></head><body><h1>Welcome</h1><p>Direct beachfront hospitality in Palawan with daily breakfast and airport transfers included for all stays.</p></body></html>',
          contentType: 'text/html',
          headers: {
            'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
            'strict-transport-security': 'max-age=31536000; includeSubDomains',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'strict-origin-when-cross-origin',
            'permissions-policy': 'camera=()',
          },
          setCookies: [],
        };
      },
      runSpeed: async () => ({ speed: null, reason: 'Skipped in unit test' }),
      probeTls: async () => ({ protocol: 'TLSv1.3', certificateValid: true, validTo: null }),
    },
  });

  assert.ok(fullAudit.security);
  assert.equal(fullAudit.security?.badgeEligible, true);
  assert.equal(fullAudit.security?.tls.protocol, 'TLSv1.3');
  assert.equal(fullAudit.findings.some((f) => f.id === 'sec-csp' && f.status === 'pass'), true);

  // MCP tool tourforge_generate_repo_fixes surfaces security snippets & badge when eligible
  const mcpFixes = await handleMcpToolCall('tourforge_generate_repo_fixes', {
    url: 'https://clean-pass.example/',
    clientName: 'Clean Pass Resort',
    auditResult: fullAudit,
  });
  const mcpData = JSON.parse(mcpFixes.content[0].text) as {
    files: Record<string, string>;
  };
  assert.match(mcpData.files['vercel.json'], /Content-Security-Policy/);
  assert.match(mcpData.files['next.config.js'], /Strict-Transport-Security/);
  assert.match(mcpData.files['_headers'], /X-Content-Type-Options: nosniff/);
  assert.match(mcpData.files['nginx.conf'], /add_header Strict-Transport-Security/);
  assert.match(mcpData.files['security-badge.html'], /Passive Scan Checked/);
});

test('BOUNDED FIX PLAN: enforces strict allowlist, handles unknown findings safely, and rejects protected files', () => {
  assert.equal(ALLOWLISTED_FIX_PATHS.includes('vercel.json'), true);
  assert.equal(ALLOWLISTED_FIX_PATHS.includes('public/robots.txt'), true);
  assert.equal(ALLOWLISTED_FIX_PATHS.includes('generated/security-badge.html'), true);

  for (const good of ALLOWLISTED_FIX_PATHS) {
    assert.equal(isAllowlistedFixPath(good).allowed, true, `Expected ${good} to be allowlisted`);
  }
  for (const bad of [
    '.env',
    '.env.production',
    'package-lock.json',
    'bun.lock',
    'yarn.lock',
    '../.env',
    '/etc/passwd',
    'src/App.tsx',
    'config/secrets.json',
    '.git/config',
  ]) {
    assert.equal(isAllowlistedFixPath(bad).allowed, false, `Expected ${bad} to be rejected`);
  }

  const secAudit = analyzePassiveSecurity({
    finalUrl: 'https://bounded-plan.example/',
    isHttps: true,
    html: '<!doctype html><html lang="en"><head><title>Bounded Villa</title></head><body><h1>Villa</h1></body></html>',
    headers: { 'content-type': 'text/html' },
  });
  const audit = makeMinimalAudit([
    ...secAudit.findings,
    {
      id: 'seo-robots',
      category: 'seo',
      label: 'Search crawler rules (robots.txt)',
      status: 'fail',
      evidence: 'Blanket Disallow: / blocks crawlers',
      fix: 'Allow crawlers',
      businessImpact: 'Invisible',
      weight: 5,
    },
    {
      id: 'seo-title',
      category: 'seo',
      label: 'Title tag',
      status: 'fail',
      evidence: 'Missing title',
      fix: 'Add title',
      businessImpact: 'Low CTR',
      weight: 3,
    },
    {
      id: 'contact-booking-cta',
      category: 'contact',
      label: 'Clear booking CTA',
      status: 'fail',
      evidence: 'No booking button',
      fix: 'Add booking CTA in header',
      businessImpact: 'Lost leads',
      weight: 5,
    },
    {
      id: 'speed-lcp',
      category: 'speed',
      label: 'LCP',
      status: 'unknown',
      evidence: 'Timed out',
      fix: 'Retry',
      businessImpact: 'Unknown',
      weight: 5,
    },
  ]);
  audit.security = secAudit;
  audit.aiReadiness = {
    robotsChecked: true,
    botAccess: parseRobotsAiBots('User-agent: *\nDisallow: /'),
    llmsTxt: { exists: false, reason: 'HTTP 404' },
    entityCompleteness: {
      hasBusinessType: false,
      hasAddress: false,
      hasTelephone: false,
      hasOpeningHours: false,
      hasPriceRange: false,
      hasSameAs: false,
      hasFaqPage: false,
      hasGeo: false,
    },
  };

  const aiSummary = buildAiReadinessSummary(audit);
  const repoChanges = buildRepoChangeChecklist(audit, aiSummary);
  // Inject both a protected path snippet and an unknown finding into repoChanges to verify planner guardrails
  repoChanges.push({
    findingId: 'custom-unsafe-test',
    priority: 'P1',
    severity: 'high',
    title: 'Should reject .env write',
    evidence: 'Test evidence',
    actionSummary: 'Do not write .env',
    targetRepoPaths: ['.env', 'package-lock.json'],
    snippets: {
      '.env': 'API_KEY=secret123',
      'package-lock.json': '{}',
    },
  });
  repoChanges.push({
    findingId: 'speed-lcp',
    priority: 'P1',
    severity: 'medium',
    title: 'Unknown LCP finding',
    evidence: 'Timed out',
    actionSummary: 'Retry speed test',
    targetRepoPaths: ['index.html'],
  });

  const plan = buildApplyPlan({
    audit,
    repoChanges,
    existingFiles: ['vercel.json', 'index.html', 'package.json'],
    now: new Date('2026-11-23T00:00:00.000Z'),
  });

  assert.equal(plan.actions.some((a) => a.path === 'vercel.json' && a.safe && a.operation === 'merge-config'), true);
  assert.equal(plan.actions.some((a) => a.path === 'public/robots.txt' && a.safe), true);
  assert.equal(plan.actions.some((a) => a.path === 'public/llms.txt' && a.safe), true);
  assert.equal(plan.actions.some((a) => a.path === 'index.html' && a.safe && a.operation === 'replace-placeholder'), true);
  assert.equal(plan.actions.some((a) => a.path === '.env' && a.safe === false), true);
  assert.equal(plan.actions.some((a) => a.path === 'package-lock.json' && a.safe === false), true);
  assert.equal(plan.actions.filter((a) => a.safe).every((a) => isAllowlistedFixPath(a.path).allowed), true);
  assert.equal(plan.unhandledFindings.some((u) => u.findingId === 'contact-booking-cta'), true);
  assert.equal(plan.unhandledFindings.some((u) => u.findingId === 'speed-lcp'), true);
});

test('BOUNDED FIX MERGERS: merges headers safely, skips ambiguous configs, and redacts secrets', () => {
  // 1. vercel.json preserves existing config + existing headers and appends missing ones
  const existingVercel = JSON.stringify(
    {
      framework: 'nextjs',
      headers: [
        {
          source: '/(.*)',
          headers: [{ key: 'X-Custom-Header', value: 'keep-me' }],
        },
      ],
    },
    null,
    2
  );
  const snippetVercel = JSON.stringify({
    headers: [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Custom-Header', value: 'overwrite-attempt' },
          { key: 'Content-Security-Policy', value: "default-src 'self'" },
        ],
      },
    ],
  });
  const mergedVercel = mergeVercelJsonConfig(existingVercel, snippetVercel);
  assert.equal(mergedVercel.ok, true);
  assert.equal(mergedVercel.changed, true);
  const parsedVercel = JSON.parse(mergedVercel.content) as {
    framework: string;
    headers: Array<{ headers: Array<{ key: string; value: string }> }>;
  };
  assert.equal(parsedVercel.framework, 'nextjs');
  assert.equal(
    parsedVercel.headers[0].headers.find((h) => h.key === 'X-Custom-Header')?.value,
    'keep-me'
  );
  assert.equal(
    parsedVercel.headers[0].headers.some((h) => h.key === 'Content-Security-Policy'),
    true
  );

  // Ambiguous vercel.json skips
  assert.equal(mergeVercelJsonConfig('{ "headers": "not-an-array" }', snippetVercel).ok, false);

  // 2. Netlify _headers merge
  const mergedHeaders = mergeNetlifyHeaders(
    '/*\n  X-Frame-Options: DENY\n\n/assets/*\n  Cache-Control: max-age=3600\n',
    '/*\n  X-Frame-Options: SAMEORIGIN\n  X-Content-Type-Options: nosniff\n'
  );
  assert.equal(mergedHeaders.ok, true);
  assert.equal(mergedHeaders.changed, true);
  assert.match(mergedHeaders.content, /X-Frame-Options: DENY/);
  assert.equal(mergedHeaders.content.includes('SAMEORIGIN'), false);
  assert.match(mergedHeaders.content, /X-Content-Type-Options: nosniff/);

  // 3. nginx.conf single vs multiple server blocks
  const singleNginx = 'server {\n  listen 443 ssl;\n  server_name example.com;\n}\n';
  const mergedNginx = mergeNginxConf(
    singleNginx,
    'add_header X-Content-Type-Options "nosniff" always;\nserver_tokens off;\n'
  );
  assert.equal(mergedNginx.ok, true);
  assert.match(mergedNginx.content, /add_header X-Content-Type-Options/);

  const multiNginx = 'server {\n  listen 80;\n}\nserver {\n  listen 443;\n}\n';
  assert.equal(mergeNginxConf(multiNginx, 'server_tokens off;').ok, false);

  // 4. next.config.js plain vs wrapped/existing headers
  const plainNext = 'const nextConfig = {\n  reactStrictMode: true,\n};\nmodule.exports = nextConfig;\n';
  const snippetNext =
    'module.exports = {\n  async headers() {\n    return [{ source: "/(.*)", headers: [] }];\n  },\n};\n';
  const mergedNext = mergeNextConfigJs(plainNext, snippetNext);
  assert.equal(mergedNext.ok, true);
  assert.match(mergedNext.content, /async headers\(\)/);

  const wrappedNext = 'module.exports = withMDX({ reactStrictMode: true });\n';
  assert.equal(mergeNextConfigJs(wrappedNext, snippetNext).ok, false);

  // 5. robots.txt refusal on blanket Disallow: /
  assert.equal(mergeRobotsTxt('User-agent: *\nDisallow: /\n', 'User-agent: *\nAllow: /\n').ok, false);
  const okRobots = mergeRobotsTxt('User-agent: *\nAllow: /\n', 'User-agent: *\nAllow: /\n');
  assert.equal(okRobots.ok, true);
  assert.match(okRobots.content, /OAI-SearchBot/);

  // 6. Metadata placeholder replacement
  const tplHtml =
    '<html><head><!-- TOURFORGE:SEO_TITLE --><!-- TOURFORGE:META_DESCRIPTION --><!-- TOURFORGE:JSONLD --></head><body></body></html>';
  const patchedHtml = applyMetadataPlaceholders(tplHtml, 'index.html', {
    title: 'Coral Resort',
    description: 'Beachfront resort',
    schemaJsonLdTag: '<script type="application/ld+json">{}</script>',
  });
  assert.equal(patchedHtml.ok, true);
  assert.match(patchedHtml.content, /<title>Coral Resort<\/title>/);
  assert.match(patchedHtml.content, /<meta name="description" content="Beachfront resort" \/>/);
  assert.match(patchedHtml.content, /application\/ld\+json/);

  assert.equal(
    applyMetadataPlaceholders('<html><head><title>Existing</title></head></html>', 'index.html', {
      title: 'New',
    }).ok,
    false
  );

  // 7. Secret redaction helper
  const synthToken = ['ghp_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ999999'].join('');
  const synthAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const redacted = redactSecretsFromText(`token=${synthToken} aws=${synthAws} Bearer mySuperSecretBearerToken12345`);
  assert.equal(redacted.includes(synthToken), false);
  assert.equal(redacted.includes(synthAws), false);
  assert.equal(redacted.includes('mySuperSecretBearerToken12345'), false);
});

test('APPLY REPO FIXES INTEGRATION: bare git fixture supports --dry-run, --apply with Draft PR, and build-failure abort with zero push', async () => {
  const execFile = promisify(execFileCb);
  const runGit = async (args: string[], cwd: string) =>
    execFile('git', args, { cwd, maxBuffer: 5 * 1024 * 1024 });

  const cliDefaults = parseApplyCliArgs(['--repo', 'agency/client-site', '--audit', 'bundle.json']);
  assert.equal('help' in cliDefaults, false);
  if (!('help' in cliDefaults)) {
    assert.equal(cliDefaults.dryRun, true);
  }
  assert.throws(() => validateRepoSlug('invalid slug/with spaces'));
  assert.throws(() => validateFixBranchName('main'));
  assert.throws(() => validateFixBranchName('master'));
  assert.throws(() => validateFixBranchName('feature/no-fix-prefix'));

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tourforge-git-fixture-'));
  try {
    const bareDir = path.join(tmpRoot, 'origin.git');
    const seedDir = path.join(tmpRoot, 'seed');
    await fs.mkdir(bareDir, { recursive: true });
    await fs.mkdir(seedDir, { recursive: true });

    await runGit(['init', '--bare'], bareDir);
    await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], bareDir);

    await runGit(['init'], seedDir);
    await runGit(['checkout', '-b', 'main'], seedDir);
    await runGit(['config', 'user.name', 'Test Author'], seedDir);
    await runGit(['config', 'user.email', 'test@example.com'], seedDir);

    await fs.writeFile(
      path.join(seedDir, 'package.json'),
      JSON.stringify(
        {
          name: 'client-site',
          private: true,
          scripts: {
            lint: 'node -e "process.exit(0)"',
            build: 'node -e "process.exit(0)"',
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    await fs.writeFile(
      path.join(seedDir, 'vercel.json'),
      JSON.stringify(
        {
          headers: [
            {
              source: '/(.*)',
              headers: [{ key: 'X-Custom-Existing', value: '1' }],
            },
          ],
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    await fs.writeFile(path.join(seedDir, 'README.md'), '# Client Site\n', 'utf8');

    await runGit(['add', '.'], seedDir);
    await runGit(['commit', '-m', 'Initial commit'], seedDir);
    await runGit(['remote', 'add', 'origin', bareDir], seedDir);
    await runGit(['push', '-u', 'origin', 'main'], seedDir);

    const secAudit = analyzePassiveSecurity({
      finalUrl: 'https://client-site.example/',
      isHttps: true,
      html: '<!doctype html><html lang="en"><head><title>Client Site</title></head><body><h1>Client Site</h1></body></html>',
      headers: { 'content-type': 'text/html' },
    });
    const audit = makeMinimalAudit([
      ...secAudit.findings,
      {
        id: 'seo-robots',
        category: 'seo',
        label: 'Search crawler rules (robots.txt)',
        status: 'fail',
        evidence: 'Blanket Disallow: /',
        fix: 'Allow crawlers',
        businessImpact: 'Hidden from AI and search',
        weight: 5,
      },
    ]);
    audit.security = secAudit;
    const bundle = buildAgentOutputBundle({
      url: 'https://client-site.example/',
      clientName: 'Client Site',
      businessType: 'Boutique Resort',
      audit,
      scorecard: computeScorecard(audit, createEmptyManualFootprint(), createDefaultAssumptions()),
      manual: createEmptyManualFootprint(),
    });

    const cloneUrl = pathToFileURL(bareDir).href;

    // 1. Dry-run: must compute diff without writing to bare origin
    const dryRes = await executeApplyRepoFixes({
      repo: 'agency/client-site',
      bundle: bundle as unknown as Record<string, unknown>,
      branch: 'fix/tourforge-2026-11-23',
      dryRun: true,
      deps: { cloneSource: cloneUrl },
    });
    assert.equal(dryRes.dryRun, true);
    assert.equal(dryRes.applied, false);
    assert.equal(dryRes.prUrl, null);
    assert.equal(dryRes.appliedFiles.some((f) => f.path === 'vercel.json'), true);
    assert.equal(dryRes.appliedFiles.some((f) => f.path === 'public/robots.txt'), true);
    assert.match(dryRes.diff, /X-Custom-Existing/);
    assert.match(dryRes.diff, /Content-Security-Policy/);

    const headsAfterDry = (await runGit(['ls-remote', '--heads', bareDir], tmpRoot)).stdout;
    assert.equal(headsAfterDry.includes('fix/tourforge-2026-11-23'), false);

    // 2. Apply mode: pushes branch fix/tourforge-2026-11-23 and invokes Draft PR creator
    const prCalls: Array<{ repo: string; branch: string; title: string; body: string }> = [];
    const applyRes = await executeApplyRepoFixes({
      repo: 'agency/client-site',
      bundle: bundle as unknown as Record<string, unknown>,
      branch: 'fix/tourforge-2026-11-23',
      dryRun: false,
      deps: {
        cloneSource: cloneUrl,
        createDraftPr: async (args) => {
          prCalls.push(args);
          return 'https://github.com/agency/client-site/pull/42';
        },
      },
    });
    assert.equal(applyRes.applied, true);
    assert.equal(applyRes.prUrl, 'https://github.com/agency/client-site/pull/42');
    assert.equal(applyRes.buildVerified, false);
    assert.equal(prCalls.length, 1);
    const prCallArgs = prCalls[0];
    assert.equal(prCallArgs.branch, 'fix/tourforge-2026-11-23');
    assert.match(prCallArgs.body, /Before Overall Score:/);
    assert.match(prCallArgs.body, /Before Passive Security Score:/);
    assert.match(prCallArgs.body, /Re-run audit against preview URL to confirm/);
    assert.match(prCallArgs.body, /Not build-verified/);

    const headsAfterApply = (await runGit(['ls-remote', '--heads', bareDir], tmpRoot)).stdout;
    assert.equal(headsAfterApply.includes('refs/heads/fix/tourforge-2026-11-23'), true);

    // Verify pushed vercel.json kept original header and added CSP
    const showVercel = (await runGit(['show', 'fix/tourforge-2026-11-23:vercel.json'], bareDir)).stdout;
    assert.match(showVercel, /X-Custom-Existing/);
    assert.match(showVercel, /Content-Security-Policy/);

    // 3. Failing repo build must abort with zero push and zero PR call
    await fs.writeFile(
      path.join(seedDir, 'package.json'),
      JSON.stringify(
        {
          name: 'client-site',
          private: true,
          scripts: {
            build: 'node -e "process.exit(1)"',
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    await runGit(['add', 'package.json'], seedDir);
    await runGit(['commit', '-m', 'Break build for verification test'], seedDir);
    await runGit(['push', 'origin', 'main'], seedDir);

    let prCalledOnFailure = false;
    const failedBuildRes = await executeApplyRepoFixes({
      repo: 'agency/client-site',
      bundle: bundle as unknown as Record<string, unknown>,
      branch: 'fix/tourforge-fail-check',
      dryRun: false,
      trustRepo: true, // opt in so the fixture's failing build script actually runs
      deps: {
        cloneSource: cloneUrl,
        createDraftPr: async () => {
          prCalledOnFailure = true;
          return 'https://github.com/agency/client-site/pull/99';
        },
      },
    });
    assert.equal(failedBuildRes.applied, false);
    assert.equal(failedBuildRes.prUrl, null);
    assert.equal(prCalledOnFailure, false);
    assert.match(failedBuildRes.abortedReason || '', /Repo build failed/i);

    const headsAfterFail = (await runGit(['ls-remote', '--heads', bareDir], tmpRoot)).stdout;
    assert.equal(headsAfterFail.includes('refs/heads/fix/tourforge-fail-check'), false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('APPLY REPO FIXES BUILD VERIFICATION: buildVerified true only when lint/build ran and passed, never on a dry run', async () => {
  const execFile = promisify(execFileCb);
  const runGit = async (args: string[], cwd: string) =>
    execFile('git', args, { cwd, maxBuffer: 5 * 1024 * 1024 });

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tourforge-verify-fixture-'));
  try {
    const bareDir = path.join(tmpRoot, 'origin.git');
    const seedDir = path.join(tmpRoot, 'seed');
    await fs.mkdir(bareDir, { recursive: true });
    await fs.mkdir(seedDir, { recursive: true });

    await runGit(['init', '--bare'], bareDir);
    await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], bareDir);
    await runGit(['init'], seedDir);
    await runGit(['checkout', '-b', 'main'], seedDir);
    await runGit(['config', 'user.name', 'Test Author'], seedDir);
    await runGit(['config', 'user.email', 'test@example.com'], seedDir);

    await fs.writeFile(path.join(seedDir, 'README.md'), '# Client Site\n', 'utf8');
    await runGit(['add', '.'], seedDir);
    await runGit(['commit', '-m', 'Initial commit'], seedDir);
    await runGit(['remote', 'add', 'origin', bareDir], seedDir);
    await runGit(['push', '-u', 'origin', 'main'], seedDir);

    const writePackageJson = async (scripts: Record<string, string>) => {
      await fs.writeFile(
        path.join(seedDir, 'package.json'),
        JSON.stringify({ name: 'client-site', private: true, scripts }, null, 2) + '\n',
        'utf8'
      );
      await runGit(['add', 'package.json'], seedDir);
      await runGit(['commit', '-m', 'Set scripts'], seedDir);
      await runGit(['push', 'origin', 'main'], seedDir);
    };

    await writePackageJson({
      lint: 'node -e "process.exit(0)"',
      build: 'node -e "process.exit(0)"',
    });

    const secAudit = analyzePassiveSecurity({
      finalUrl: 'https://client-site.example/',
      isHttps: true,
      html: '<!doctype html><html lang="en"><head><title>Client Site</title></head><body><h1>Client Site</h1></body></html>',
      headers: { 'content-type': 'text/html' },
    });
    const audit = makeMinimalAudit([
      ...secAudit.findings,
      {
        id: 'seo-robots',
        category: 'seo',
        label: 'Search crawler rules (robots.txt)',
        status: 'fail',
        evidence: 'Blanket Disallow: /',
        fix: 'Allow crawlers',
        businessImpact: 'Hidden from AI and search',
        weight: 5,
      },
    ]);
    audit.security = secAudit;
    const bundle = buildAgentOutputBundle({
      url: 'https://client-site.example/',
      clientName: 'Client Site',
      businessType: 'Boutique Resort',
      audit,
      scorecard: computeScorecard(audit, createEmptyManualFootprint(), createDefaultAssumptions()),
      manual: createEmptyManualFootprint(),
    });
    const bundleJson = bundle as unknown as Record<string, unknown>;
    const cloneUrl = pathToFileURL(bareDir).href;

    // 1. Dry run with --trust-repo: nothing was verified, so buildVerified must be false
    const dryRes = await executeApplyRepoFixes({
      repo: 'agency/client-site',
      bundle: bundleJson,
      branch: 'fix/tourforge-verify-dry',
      dryRun: true,
      trustRepo: true,
      deps: { cloneSource: cloneUrl },
    });
    assert.equal(dryRes.dryRun, true);
    assert.equal(dryRes.buildVerified, false);
    assert.match(dryRes.prBody, /Not build-verified/);

    // 2. Apply with --trust-repo and passing lint/build: buildVerified is true
    const prBodies: string[] = [];
    const applyRes = await executeApplyRepoFixes({
      repo: 'agency/client-site',
      bundle: bundleJson,
      branch: 'fix/tourforge-verify-ok',
      dryRun: false,
      trustRepo: true,
      deps: {
        cloneSource: cloneUrl,
        createDraftPr: async (args) => {
          prBodies.push(args.body);
          return 'https://github.com/agency/client-site/pull/7';
        },
      },
    });
    assert.equal(applyRes.applied, true);
    assert.equal(applyRes.buildVerified, true);
    assert.match(applyRes.prBody, /Build-verified/);
    assert.equal(prBodies.length, 1);
    assert.match(prBodies[0], /Build-verified/);

    // 3. Apply with --trust-repo but the repo defines no lint/build scripts:
    // nothing ran, so buildVerified must stay false even though the apply succeeded
    await writePackageJson({});
    const noScriptsRes = await executeApplyRepoFixes({
      repo: 'agency/client-site',
      bundle: bundleJson,
      branch: 'fix/tourforge-verify-noscripts',
      dryRun: false,
      trustRepo: true,
      deps: {
        cloneSource: cloneUrl,
        createDraftPr: async (args) => {
          prBodies.push(args.body);
          return 'https://github.com/agency/client-site/pull/8';
        },
      },
    });
    assert.equal(noScriptsRes.applied, true);
    assert.equal(noScriptsRes.buildVerified, false);
    assert.match(noScriptsRes.prBody, /Not build-verified/);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('CONTACT BOOK DIRECT: link classification separates on-site pages, engines, OTA booking, OTA reviews and enquiry channels', () => {
  const parsed = parseHtmlWithCheerio(
    `<html><head><title>Island View Resort | El Nido</title></head><body>
      <a href="/book-now">Book now</a>
      <a href="https://hotels.cloudbeds.com/reservation/ab12">Reserve online</a>
      <a href="https://www.agoda.com/island-view">Agoda</a>
      <a href="https://www.booking.com/hotel/island-view">Booking.com</a>
      <a href="https://www.airbnb.com/rooms/12345/reviews">Guest reviews</a>
      <a href="https://www.expedia.com/Island-View-Hotel.d123">Expedia</a>
      <a href="https://www.traveloka.com/en-ph/hotel/island-view">Traveloka</a>
      <a href="https://hk.trip.com/hotels/island-view">Trip.com</a>
      <a href="https://www.hostelworld.com/stays/12345">Hostelworld</a>
      <a href="https://www.klook.com/activity/77-island-tour">Klook</a>
      <a href="https://www.tripadvisor.com/Hotel_Review-g123-d456">TripAdvisor</a>
      <a href="https://islandview.ph/tours">Our tours</a>
      <a href="#book">Book</a>
      <form action="/reserve"><input name="checkin" /><input name="guests" /></form>
      <a href="https://wa.me/639171234567">WhatsApp us</a>
    </body></html>`,
    'https://islandview.ph/'
  );

  assert.deepEqual(parsed.links.onSiteBooking, ['https://islandview.ph/book-now']);
  assert.deepEqual(parsed.links.bookingEngines, ['https://hotels.cloudbeds.com/reservation/ab12']);
  const otaHosts = parsed.links.otaBooking.map((u) => new URL(u).host);
  assert.ok(otaHosts.includes('www.agoda.com'));
  assert.ok(otaHosts.includes('www.booking.com'));
  assert.ok(otaHosts.includes('www.expedia.com'));
  assert.ok(otaHosts.includes('www.traveloka.com'));
  assert.ok(otaHosts.includes('hk.trip.com'));
  assert.ok(otaHosts.includes('www.hostelworld.com'));
  assert.ok(otaHosts.includes('www.klook.com'));
  assert.equal(
    parsed.links.otaReview.some((u) => /airbnb\.com\/rooms\/12345\/reviews/.test(u)),
    true,
    'Airbnb reviews page is a review link, not a booking link'
  );
  assert.equal(parsed.bookingFormCount, 1);
  assert.match(parsed.bookingFormActions[0] ?? '', /\/reserve/);

  const facts = collectBookDirectFacts(parsed, 'https://islandview.ph/');
  assert.equal(facts.lodging, true);
  assert.equal(facts.enquiry.some((e) => /WhatsApp/.test(e)), true);
  assert.equal(
    facts.otaReview.some((r) => /airbnb\.com\/rooms\/12345\/reviews/.test(r.url)),
    true
  );
});

test('CONTACT BOOK DIRECT: PASS for on-site booking page, known booking engine, and mixed direct plus OTA links', () => {
  const lodgingHtml = (inner: string) =>
    `<html><head><title>Island View Resort | El Nido Palawan</title></head><body>${inner}</body></html>`;

  // PASS: on-site booking page (bare "Book now" label counts only because the href points on-site)
  const onSite = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml('<a href="/book-now">Book now</a>'),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(onSite.status, 'pass');
  assert.match(onSite.evidence, /\/book-now/);
  assert.match(onSite.evidence, /homepage/);

  // PASS: known booking engine
  const engine = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml('<a href="https://hotels.cloudbeds.com/reservation/ab12">Book now</a>'),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(engine.status, 'pass');
  assert.match(engine.evidence, /Cloudbeds/);
  assert.match(engine.evidence, /hotels\.cloudbeds\.com\/reservation\/ab12/);

  // PASS: mixed direct plus OTA links — direct wins
  const mixed = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml(
            '<a href="/booking">Book direct</a><a href="https://www.agoda.com/island-view">Book on Agoda</a><a href="https://www.booking.com/hotel/island-view">Booking.com</a>'
          ),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(mixed.status, 'pass');
  assert.match(mixed.evidence, /\/booking/);
  assert.match(mixed.evidence, /agoda\.com\/island-view/);
});

test('CONTACT BOOK DIRECT: WARN when only enquiry channels, FAIL when only OTA booking links', () => {
  const lodgingHtml = (inner: string) =>
    `<html><head><title>Island View Resort | El Nido Palawan</title></head><body>${inner}</body></html>`;

  // WARN: only direct enquiry (WhatsApp, phone, email)
  const enquiry = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml(
            '<a href="https://wa.me/639171234567">WhatsApp</a><a href="tel:+639171234567">Call</a><a href="mailto:stay@islandview.ph">Email</a>'
          ),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(enquiry.status, 'warn');
  assert.match(enquiry.evidence, /WhatsApp/);
  assert.match(enquiry.evidence, /tel:\+639171234567/);

  // FAIL: the only booking path points to third-party sites, even with a bare "Book now" label
  const otaOnly = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml(
            '<a href="https://www.agoda.com/island-view">Book now</a><a href="https://www.booking.com/hotel/island-view">See rates</a>'
          ),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(otaOnly.status, 'fail');
  assert.match(otaOnly.evidence, /agoda\.com\/island-view/);
  assert.match(otaOnly.evidence, /booking\.com\/hotel\/island-view/);

  // An OTA review page alone is not a booking path: reviews + enquiry channels stays WARN
  const reviewOnly = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml(
            '<a href="https://www.airbnb.com/rooms/12345/reviews">Airbnb reviews</a><a href="https://wa.me/639171234567">WhatsApp</a>'
          ),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(reviewOnly.status, 'warn');
  assert.match(reviewOnly.evidence, /airbnb\.com\/rooms\/12345\/reviews/);
});

test('CONTACT BOOK DIRECT: UNKNOWN for unreadable pages and non-lodging businesses; sampled pages refine the result', () => {
  const lodgingHtml = (inner: string) =>
    `<html><head><title>Island View Resort | El Nido Palawan</title></head><body>${inner}</body></html>`;

  // UNKNOWN: page blocked or unreadable
  const unreadable = buildBookDirectFinding({
    homepage: { url: 'https://islandview.ph/', readable: false, facts: null },
    sampled: [],
  });
  assert.equal(unreadable.status, 'unknown');

  // UNKNOWN: nothing shows the business offers accommodation — never fail a non-lodging business
  const diveShop = buildBookDirectFinding({
    homepage: {
      url: 'https://elnidodive.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          '<html><head><title>El Nido Dive Center | Daily dive trips and courses</title></head><body><a href="https://www.agoda.com/some-hotel">Partner hotel</a></body></html>',
          'https://elnidodive.ph/'
        ),
        'https://elnidodive.ph/'
      ),
    },
    sampled: [],
  });
  assert.equal(diveShop.status, 'unknown');
  assert.match(diveShop.evidence, /accommodation/);

  // Sampled pages refine the result and name the page each link is on
  const homepageWarn = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(
          lodgingHtml('<a href="https://wa.me/639171234567">WhatsApp</a>'),
          'https://islandview.ph/'
        ),
        'https://islandview.ph/'
      ),
    },
    sampled: [
      {
        url: 'https://islandview.ph/tours',
        readable: true,
        facts: {
          directPages: [],
          bookingFormActions: [],
          engines: [],
          otaBooking: [{ name: 'Booking.com', url: 'https://www.booking.com/hotel/island-view' }],
          otaReview: [],
          otherBooking: [],
          reservationForms: [],
          enquiry: [],
          lodging: true,
        },
      },
    ],
  });
  assert.equal(homepageWarn.status, 'warn'); // sampled OTA + direct enquiry channels: guests can still enquire direct
  assert.match(homepageWarn.evidence, /\/tours/);
  assert.match(homepageWarn.evidence, /booking\.com\/hotel\/island-view/);

  const sampledEngine = buildBookDirectFinding({
    homepage: {
      url: 'https://islandview.ph/',
      readable: true,
      facts: collectBookDirectFacts(
        parseHtmlWithCheerio(lodgingHtml(''), 'https://islandview.ph/'),
        'https://islandview.ph/'
      ),
    },
    sampled: [
      {
        url: 'https://islandview.ph/stay',
        readable: true,
        facts: {
          directPages: [],
          bookingFormActions: [],
          engines: [{ name: 'Beds24', url: 'https://www.beds24.com/booking/islandview' }],
          otaBooking: [],
          otaReview: [],
          otherBooking: [],
          reservationForms: [],
          enquiry: [],
          lodging: true,
        },
      },
    ],
  });
  assert.equal(sampledEngine.status, 'pass');
  assert.match(sampledEngine.evidence, /\/stay/);
  assert.match(sampledEngine.evidence, /Beds24/);
});

test('CONTACT BOOK DIRECT: finding feeds score, repair list, and leaves the lost-leads estimate unchanged', () => {
  const contactFindings = (bookDirect: AuditFinding): AuditFinding[] => [
    {
      id: 'contact-tel',
      category: 'contact',
      label: 'Clickable phone link',
      status: 'pass',
      evidence: '1 tel: link',
      fix: 'Keep the tel: link.',
      businessImpact: 'Mobile callers can tap to call.',
      weight: 3,
    },
    {
      id: 'contact-messaging',
      category: 'contact',
      label: 'Direct messaging link',
      status: 'pass',
      evidence: 'WhatsApp=1',
      fix: 'Keep the chat button.',
      businessImpact: 'Chat converts.',
      weight: 5,
    },
    {
      id: 'contact-booking-cta',
      category: 'contact',
      label: 'Clear booking CTA',
      status: 'pass',
      evidence: 'Matched: Book Now',
      fix: 'Keep the button.',
      businessImpact: 'CTAs convert.',
      weight: 5,
    },
    {
      id: 'contact-form-or-booking',
      category: 'contact',
      label: 'Lead capture form or booking path',
      status: 'pass',
      evidence: '1 form, 1 CTA',
      fix: 'Keep the form.',
      businessImpact: 'Overnight traffic can enquire.',
      weight: 3,
    },
    bookDirect,
  ];

  const passBookDirect: AuditFinding = {
    id: 'contact-book-direct',
    category: 'contact',
    label: 'Guests can book direct on the website',
    status: 'pass',
    evidence: 'On-site booking page /book-now on the homepage.',
    fix: 'Keep it easy to find.',
    businessImpact: 'You keep the guest relationship.',
    weight: 5,
  };
  const warnBookDirect: AuditFinding = {
    ...passBookDirect,
    status: 'warn',
    evidence: 'Guests can only enquire: WhatsApp link.',
  };

  const manual = createEmptyManualFootprint();
  const assumptions = createDefaultAssumptions();
  const assumptionsWithTraffic = { ...assumptions, monthlyVisitors: 2000, avgBookingValuePhp: 3500 };

  const allPass = computeScorecard(
    makeMinimalAudit(contactFindings(passBookDirect)),
    manual,
    assumptionsWithTraffic
  );
  const bookDirectWarn = computeScorecard(
    makeMinimalAudit(contactFindings(warnBookDirect)),
    manual,
    assumptionsWithTraffic
  );

  const contactAllPass = allPass.categories.find((c) => c.id === 'contact')?.score ?? -1;
  const contactWarn = bookDirectWarn.categories.find((c) => c.id === 'contact')?.score ?? -1;
  assert.equal(contactAllPass, 100);
  assert.ok(contactWarn < 100, `warn on book-direct must lower the contact score (${contactWarn})`);
  assert.equal(bookDirectWarn.overallScore !== allPass.overallScore, true);

  // The lost-leads estimate must not read the new finding
  const estimateWithPass = computeIgnoredLeadsEstimate(
    contactFindings(passBookDirect),
    manual,
    assumptionsWithTraffic
  );
  const estimateWithWarn = computeIgnoredLeadsEstimate(
    contactFindings(warnBookDirect),
    manual,
    assumptionsWithTraffic
  );
  assert.deepEqual(
    {
      low: estimateWithWarn.revenueLostPhpLow,
      high: estimateWithWarn.revenueLostPhpHigh,
      pct: estimateWithWarn.effectiveLossPct,
    },
    {
      low: estimateWithPass.revenueLostPhpLow,
      high: estimateWithPass.revenueLostPhpHigh,
      pct: estimateWithPass.effectiveLossPct,
    }
  );
  assert.notEqual(estimateWithWarn.revenueLostPhpLow, null);

  // The repair list (repo change checklist) includes the finding with contact component paths
  const checklistAudit = makeMinimalAudit(contactFindings({ ...warnBookDirect }));
  const checklist = buildRepoChangeChecklist(
    checklistAudit,
    buildAiReadinessSummary(checklistAudit),
    'business'
  );
  const bookDirectAction = checklist.find((a) => a.findingId === 'contact-book-direct');
  assert.notEqual(bookDirectAction, undefined);
  assert.equal(
    bookDirectAction?.targetRepoPaths.some((p) => p.startsWith('src/components/')),
    true
  );
});

test('CONTACT BOOK DIRECT field corrections: enquiry WARN, unlisted engine UNKNOWN, booking subdomain PASS, Google Form WARN, newsletter FAIL', () => {
  const buildFinding = (inner: string) =>
    buildBookDirectFinding({
      homepage: {
        url: 'https://palmcove.ph/',
        readable: true,
        facts: collectBookDirectFacts(
          parseHtmlWithCheerio(
            `<html><head><title>Palm Cove Resort | Palawan Beach Stays</title></head><body>${inner}</body></html>`,
            'https://palmcove.ph/'
          ),
          'https://palmcove.ph/'
        ),
      },
      sampled: [],
    });
  const agoda = '<a href="https://www.agoda.com/palm-cove-resort">Book on Agoda</a>';

  // 1. Agoda + WhatsApp → WARN (was FAIL). FAIL only when there is no direct way to book or enquire.
  const agodaWhatsapp = buildFinding(`${agoda}<a href="https://wa.me/639171234567">WhatsApp us</a>`);
  assert.equal(agodaWhatsapp.status, 'warn');
  assert.match(agodaWhatsapp.evidence, /wa\.me\/639171234567/);
  assert.match(agodaWhatsapp.evidence, /agoda\.com\/palm-cove-resort/);

  // 1b. Agoda + phone and Messenger → WARN
  const agodaPhoneMessenger = buildFinding(
    `${agoda}<a href="tel:+639171234567">Call us</a><a href="https://m.me/palmcove">Messenger</a>`
  );
  assert.equal(agodaPhoneMessenger.status, 'warn');
  assert.match(agodaPhoneMessenger.evidence, /tel:\+639171234567/);
  assert.match(agodaPhoneMessenger.evidence, /m\.me\/palmcove/);

  // 2. Agoda + "Book now" to an unlisted external engine → UNKNOWN for manual review (was FAIL)
  const agodaSirvoy = buildFinding(
    `${agoda}<a href="https://secured.sirvoy.com/book">Book now</a>`
  );
  assert.equal(agodaSirvoy.status, 'unknown');
  assert.match(agodaSirvoy.evidence, /secured\.sirvoy\.com\/book/);

  // 3. Agoda + "Book now" to book.<the resort's own domain> → PASS (was FAIL)
  const agodaOwnSubdomain = buildFinding(`${agoda}<a href="https://book.palmcove.ph/">Book now</a>`);
  assert.equal(agodaOwnSubdomain.status, 'pass');
  assert.match(agodaOwnSubdomain.evidence, /book\.palmcove\.ph/);

  // 3b. booking path on a www./bare-domain variant of the resort's own domain → PASS
  const agodaOwnPath = buildFinding(`${agoda}<a href="https://www.palmcove.ph/book-online">Book now</a>`);
  assert.equal(agodaOwnPath.status, 'pass');
  assert.match(agodaOwnPath.evidence, /www\.palmcove\.ph\/book-online/);

  // 4. Agoda + "Reserve your stay" to a Google Form → WARN (was FAIL)
  const agodaGoogleForm = buildFinding(
    `${agoda}<a href="https://forms.gle/xReserveExample123">Reserve your stay</a>`
  );
  assert.equal(agodaGoogleForm.status, 'warn');
  assert.match(agodaGoogleForm.evidence, /forms\.gle\/xReserveExample123/);

  // 5. Agoda + newsletter signup only → FAIL (was PASS: "updates" matched "dates")
  const agodaNewsletter = buildFinding(
    `${agoda}<form action="/subscribe"><input type="email" name="email_updates" /><button type="submit">Sign up</button></form>`
  );
  assert.equal(agodaNewsletter.status, 'fail');
  assert.match(agodaNewsletter.evidence, /agoda\.com\/palm-cove-resort/);

  // 6. Trip.com match limited to trip.com: regional subdomains count, lookalike hosts do not
  const tripParsed = parseHtmlWithCheerio(
    `<html><head><title>Palm Cove Resort | Palawan Beach Stays</title></head><body>
      <a href="https://hk.trip.com/hotels/palm-cove">Trip.com</a>
      <a href="https://www.tripadvisor.com/Hotel_Review-g123-d456">TripAdvisor reviews</a>
      <a href="https://trip.partner-resorts.example/book">Partner bookings</a>
    </body></html>`,
    'https://palmcove.ph/'
  );
  const tripHosts = tripParsed.links.otaBooking.map((u) => new URL(u).host);
  assert.deepEqual(tripHosts, ['hk.trip.com']);
  assert.equal(
    tripParsed.links.tripadvisor.some((u) => /tripadvisor\.com/.test(u)),
    true,
    'TripAdvisor stays a review-site link, never a Trip.com booking link'
  );
  assert.equal(
    tripParsed.links.otherBooking.some((u) => /trip\.partner-resorts\.example\/book/.test(u)),
    true,
    'booking path on an unrecognised host with a "trip" label is not an OTA link'
  );
});

test('VERIFY FIX & MCP BOUNDED APPLY: computes before->after delta including security and keeps tourforge_apply_repo_fixes manual-only', async () => {
  const verifyCli = parseVerifyCliArgs([
    '--url',
    'https://preview.client.example',
    '--bundle',
    './bundle.json',
    '--pr',
    '42',
    '--repo',
    'agency/client-site',
  ]);
  assert.equal('help' in verifyCli, false);
  if (!('help' in verifyCli)) {
    assert.equal(verifyCli.previewUrl, 'https://preview.client.example');
    assert.equal(verifyCli.prRef, '42');
  }

  const weakSec = analyzePassiveSecurity({
    finalUrl: 'https://client-site.example/',
    isHttps: true,
    html: '<html><head><title>Client</title></head><body><h1>Client</h1></body></html>',
    headers: { 'content-type': 'text/html' },
  });
  const beforeAudit = makeMinimalAudit([
    ...weakSec.findings,
    {
      id: 'seo-robots',
      category: 'seo',
      label: 'Search crawler rules (robots.txt)',
      status: 'fail',
      evidence: 'Blanket Disallow: /',
      fix: 'Allow',
      businessImpact: 'Hidden',
      weight: 5,
    },
  ]);
  beforeAudit.security = weakSec;
  const beforeBundle = buildAgentOutputBundle({
    url: 'https://client-site.example/',
    clientName: 'Client Site',
    businessType: 'Resort',
    audit: beforeAudit,
    scorecard: computeScorecard(beforeAudit, createEmptyManualFootprint(), createDefaultAssumptions()),
    manual: createEmptyManualFootprint(),
  });

  const strongSec = analyzePassiveSecurity({
    finalUrl: 'https://preview.client.example/',
    isHttps: true,
    html: '<html><head><title>Client</title></head><body><h1>Client</h1></body></html>',
    headers: {
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=()',
    },
  });
  const afterAudit = makeMinimalAudit([
    ...strongSec.findings,
    {
      id: 'seo-robots',
      category: 'seo',
      label: 'Search crawler rules (robots.txt)',
      status: 'pass',
      evidence: 'Crawlers allowed',
      fix: 'None',
      businessImpact: 'Indexed',
      weight: 1,
    },
  ]);
  afterAudit.security = strongSec;

  const deltaOnly = computeScoreDeltaReport({
    previewUrl: 'https://preview.client.example/',
    beforeBundleOrAudit: beforeBundle as unknown as Record<string, unknown>,
    afterAudit,
  });
  assert.match(deltaOnly.overallSummary, /^before \d+ -> after 100 \(\+\d+\)$/);
  assert.match(deltaOnly.securitySummary, /^before \d+ -> after 100 \(\+\d+\)$/);
  assert.equal(deltaOnly.resolvedFindingIds.includes('sec-csp'), true);
  assert.equal(deltaOnly.resolvedFindingIds.includes('seo-robots'), true);

  const postedComments: Array<{ prRef: string; repo?: string | null; body: string }> = [];
  const verified = await executeVerifyFix({
    previewUrl: 'https://preview.client.example/',
    bundle: beforeBundle as unknown as Record<string, unknown>,
    prRef: '42',
    repo: 'agency/client-site',
    deps: {
      runAudit: async () => afterAudit,
      postPrComment: async (args) => {
        postedComments.push(args);
      },
    },
  });
  assert.equal(verified.commented, true);
  assert.equal(postedComments.length, 1);
  assert.equal(postedComments[0].prRef, '42');
  assert.match(postedComments[0].body, /Passive Security & Headers:.*before \d+ -> after 100/);

  // MCP tools check: tourforge_apply_repo_fixes is registered, rejects unsafe branch 'main', and never runs during tourforge_audit_url
  assert.equal(MCP_TOOLS.some((t) => t.name === 'tourforge_apply_repo_fixes'), true);
  await assert.rejects(
    () =>
      handleMcpToolCall('tourforge_apply_repo_fixes', {
        repo: 'agency/client-site',
        bundle: beforeBundle as unknown as Record<string, unknown>,
        branch: 'main',
      }),
    /Branch must start with "fix\/"/
  );

  // Ephemeral local HTTP mock for /api/audit verifies tourforge_audit_url does not auto-apply fixes
  const mockServer = http.createServer((req, res) => {
    if (req.url === '/api/audit' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(afterAudit));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockServer.address();
  const prevServerUrl = process.env.TOURFORGE_SERVER_URL;
  try {
    if (addr && typeof addr === 'object') {
      process.env.TOURFORGE_SERVER_URL = `http://127.0.0.1:${addr.port}`;
    }
    const auditMcpRes = await handleMcpToolCall('tourforge_audit_url', {
      url: 'https://preview.client.example/',
    });
    const payload = JSON.parse(auditMcpRes.content[1].text) as Record<string, unknown>;
    assert.equal('prUrl' in payload, false);
    assert.equal('applyPlan' in payload, false);
    assert.ok(payload.security);
    assert.ok(payload.repoChanges);
  } finally {
    if (prevServerUrl === undefined) {
      delete process.env.TOURFORGE_SERVER_URL;
    } else {
      process.env.TOURFORGE_SERVER_URL = prevServerUrl;
    }
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});







