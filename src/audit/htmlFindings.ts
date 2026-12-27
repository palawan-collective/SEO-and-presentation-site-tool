import * as cheerio from 'cheerio';
import {
  AuditFinding,
  AuditNote,
  JsonLdEntityDetails,
  ParsedHtmlFacts,
  ParsedLinks,
  SpeedMetrics,
} from './types';
import {
  STAY_BOOKING_FIELD_HINTS,
  buildBookDirectFinding,
  classifyBookDirectHref,
  collectBookDirectFacts,
  detectBookDirectEngineHost,
  isStayBookingPath,
} from './bookDirect';

export const BUSINESS_SCHEMA_TYPES = new Set([
  'LocalBusiness',
  'Hotel',
  'LodgingBusiness',
  'Resort',
  'Restaurant',
  'CafeOrCoffeeShop',
  'MedicalClinic',
  'TravelAgency',
  'TouristAttraction',
  'Store',
]);

const CTA_PATTERN =
  /\b(?:book\s+a\s+call|book|booking|reserve|reservation|availability|check\s+rates|inquire|enquire|contact\s+us|get\s+in\s+touch|request\s+a\s+quote|get\s+a\s+quote|call\s+us|message\s+us|start\s+a\s+project|magpa-?book|mag-?reserve)\b/i;

const CTA_IGNORE_PATTERN =
  /(?:nature|marine|wildlife|forest|bird)\s+reserve|reserve\s+(?:area|park)|availability\s+of\s/i;

const CHAT_HREF_CTA_PATTERN =
  /(?:^|\/\/)(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com|(?:www\.)?(?:m\.me|messenger\.com))\b|^viber:\/\//i;

// HTTP 200 bot-wall detection. Bare words like "captcha" or "just a moment"
// occur in ordinary content ("protected by reCAPTCHA", "just a moment from
// the beach"), so on a 200 response a page only counts as a bot wall when it
// carries specific challenge wording in the body (on short, challenge-like
// pages), a challenge-only <title>, or challenge-only DOM markers. Status
// codes 403/429/503 stay unconditional.
const BOT_WALL_TITLE_PATTERN =
  /^(?:just a moment\b[.!?…]*(?:\s*[|–—-]\s.*)?$|attention required|checking your browser|access denied|ddos-guard|verifying (?:that )?you are human|verify (?:that )?you are human|captcha\b)/i;

const BOT_WALL_BODY_PATTERN =
  /verify (?:that )?you are human|verifying you are human|confirm (?:that )?you are human|checking your browser|enable javascript and cookies|complete the (?:security check|captcha|challenge)|press & hold|are you a robot|access to this page has been denied|you have been blocked|incapsula incident id|imperva incident id|performance & security by cloudflare/i;

const BOT_WALL_HTML_MARKER_PATTERN =
  /\bcf-chl\b|cf-chl-|cf-browser-verification|cf-error-details|cf-please-wait|_Incapsula_Resource/i;

// Bot-protection interstitials are tiny documents; real challenge pages run
// to a few hundred visible characters. Specific wording is only trusted on
// pages that size, so a longer article mentioning one of those phrases is
// never classified as a challenge.
const BOT_WALL_BODY_MAX_CHARS = 2000;

const SOFT_404_PATTERN = /404|not found|page not found|nothing here/i;

const JS_REQUIRED_NOSCRIPT_PATTERN = /enable\s+javascript|javascript\s+(?:is\s+)?required|requires?\s+javascript/i;

export interface HtmlContentInspection {
  classification: 'normal' | 'bot-wall' | 'soft-404' | 'js-shell';
  visibleBodyLength: number;
  title: string;
}

export function inspectHtmlContent(html: string, httpStatus: number | null): HtmlContentInspection {
  if (httpStatus === 403 || httpStatus === 429 || httpStatus === 503) {
    return { classification: 'bot-wall', visibleBodyLength: 0, title: '' };
  }

  const $ = cheerio.load(html || '');
  const title = $('head > title').first().text().replace(/\s+/g, ' ').trim();
  const h1Text = $('h1').first().text().replace(/\s+/g, ' ').trim();
  const noscriptText = $('noscript').text().replace(/\s+/g, ' ').trim();
  const hasSpaMount =
    $('#root, #app, #__next, [data-reactroot]').length > 0 ||
    JS_REQUIRED_NOSCRIPT_PATTERN.test(noscriptText);

  // Parse the document once: strip non-visible elements in place for body text.
  $('script, style, noscript, svg, template').remove();
  const visibleBodyText = ($('body').text() || $.root().text())
    .replace(/\s+/g, ' ')
    .trim();

  const titleLooksLikeChallenge = BOT_WALL_TITLE_PATTERN.test(title);
  const bodyLooksLikeChallenge =
    visibleBodyText.length > 0 &&
    visibleBodyText.length <= BOT_WALL_BODY_MAX_CHARS &&
    (BOT_WALL_BODY_PATTERN.test(visibleBodyText) ||
      BOT_WALL_HTML_MARKER_PATTERN.test(html || ''));

  if (titleLooksLikeChallenge || bodyLooksLikeChallenge) {
    return {
      classification: 'bot-wall',
      visibleBodyLength: visibleBodyText.length,
      title,
    };
  }

  if (
    httpStatus === 200 &&
    visibleBodyText.length < 300 &&
    (SOFT_404_PATTERN.test(title) || SOFT_404_PATTERN.test(h1Text))
  ) {
    return {
      classification: 'soft-404',
      visibleBodyLength: visibleBodyText.length,
      title,
    };
  }

  if (httpStatus === 200 && visibleBodyText.length < 200 && hasSpaMount) {
    return {
      classification: 'js-shell',
      visibleBodyLength: visibleBodyText.length,
      title,
    };
  }

  return {
    classification: 'normal',
    visibleBodyLength: visibleBodyText.length,
    title,
  };
}

export function evaluateHostSwitch(
  requestedUrl: string,
  finalUrl: string | null
): { redirectedFromHost?: string; note?: AuditNote } {
  if (!finalUrl) return {};
  try {
    const reqUrl = new URL(/^https?:\/\//i.test(requestedUrl) ? requestedUrl : `https://${requestedUrl}`);
    const finUrl = new URL(finalUrl);
    const reqBare = reqUrl.hostname.toLowerCase().replace(/^www\./, '');
    const finBare = finUrl.hostname.toLowerCase().replace(/^www\./, '');
    if (reqBare && finBare && reqBare !== finBare) {
      return {
        redirectedFromHost: reqUrl.hostname,
        note: {
          code: 'host-switch',
          message: `Requested ${reqUrl.hostname} but audited ${finUrl.hostname} after redirect.`,
        },
      };
    }
  } catch {
    // Ignore malformed URLs
  }
  return {};
}

export function cleanTitleToBrandName(rawTitle: string): string {
  const title = rawTitle.replace(/\s+/g, ' ').trim();
  if (!title) return '';
  const separators = [' — ', ' | ', ' - '];
  let cutIndex = -1;
  for (const sep of separators) {
    const idx = title.indexOf(sep);
    if (idx > 0 && (cutIndex === -1 || idx < cutIndex)) {
      cutIndex = idx;
    }
  }
  return (cutIndex > 0 ? title.slice(0, cutIndex) : title).trim();
}

export function extractDomainLabel(rawUrl?: string | null): string {
  if (!rawUrl || !rawUrl.trim()) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`);
    return u.hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export function deriveClientName(options: {
  explicitClientName?: string | null;
  ogSiteName?: string | null;
  pageTitle?: string | null;
  fallbackUrl?: string | null;
  defaultLabel?: string;
}): string {
  const explicit = (options.explicitClientName || '').trim();
  const ogSiteName = (options.ogSiteName || '').trim();
  const pageTitle = (options.pageTitle || '').trim();
  const strippedTitle = pageTitle ? cleanTitleToBrandName(pageTitle) : '';

  // Never keep a raw full page title if it equals the unsplit pageTitle containing separators
  const explicitIsRawTitle =
    Boolean(explicit && pageTitle && explicit === pageTitle && strippedTitle && strippedTitle !== pageTitle);

  if (explicit && !explicitIsRawTitle) {
    // Also guard against a separator-heavy explicit name when it was copied from a page title
    if (pageTitle && explicit === pageTitle && ogSiteName) {
      return ogSiteName;
    }
    return explicit;
  }

  if (ogSiteName) return ogSiteName;
  if (strippedTitle) return strippedTitle;

  const domain = extractDomainLabel(options.fallbackUrl);
  if (domain) return domain;

  return options.defaultLabel ?? 'Client Website';
}

function collectJsonLdTypesAndDetails(
  node: unknown,
  outTypes: Set<string>,
  details: JsonLdEntityDetails
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdTypesAndDetails(item, outTypes, details);
    return;
  }
  const obj = node as Record<string, unknown>;
  const rawType = obj['@type'];
  const checkType = (t: string) => {
    const trimmed = t.trim();
    if (!trimmed) return;
    outTypes.add(trimmed);
    if (trimmed === 'FAQPage' || trimmed === 'QAPage') {
      details.hasFaqPage = true;
    }
  };
  if (typeof rawType === 'string') {
    checkType(rawType);
  } else if (Array.isArray(rawType)) {
    for (const t of rawType) {
      if (typeof t === 'string') checkType(t);
    }
  }

  if (obj.address) details.hasAddress = true;
  if (obj.telephone || obj.phone) details.hasTelephone = true;
  if (obj.openingHours || obj.openingHoursSpecification) details.hasOpeningHours = true;
  if (obj.priceRange) details.hasPriceRange = true;
  if (obj.sameAs && (!Array.isArray(obj.sameAs) || obj.sameAs.length > 0)) {
    details.hasSameAs = true;
  }
  if (obj.geo || (obj.latitude !== undefined && obj.longitude !== undefined)) {
    details.hasGeo = true;
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectJsonLdTypesAndDetails(val, outTypes, details);
    }
  }
}

export function parseHtmlWithCheerio(html: string, pageUrl?: string | null): ParsedHtmlFacts {
  const $ = cheerio.load(html);

  const title = $('head > title').first().text().replace(/\s+/g, ' ').trim();
  const metaDescription = (
    $('meta[name="description"]').attr('content') ||
    $('meta[name="Description"]').attr('content') ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();

  const canonical = $('link[rel="canonical"]').attr('href')?.trim() || null;
  const viewport = $('meta[name="viewport"]').attr('content')?.trim() || null;
  const htmlLang = $('html').attr('lang')?.trim() || null;

  const h1Count = $('h1').length;
  const h2Count = $('h2').length;

  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  $('h1, h2, h3').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text.length >= 2 && text.length <= 140 && !seenHeadings.has(text)) {
      seenHeadings.add(text);
      if (headings.length < 16) headings.push(text);
    }
  });

  const ogSiteName = $('meta[property="og:site_name"]').attr('content')?.trim() || null;
  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() || null;
  const ogDescription = $('meta[property="og:description"]').attr('content')?.trim() || null;
  const ogImage = $('meta[property="og:image"]').attr('content')?.trim() || null;

  // noindex detection: <meta name="robots" content="...noindex..."> and <meta name="googlebot">
  let metaRobots: string | null = null;
  let noindex = false;
  $('meta').each((_, el) => {
    const name = ($(el).attr('name') || '').trim().toLowerCase();
    if (name !== 'robots' && name !== 'googlebot') return;
    const content = ($(el).attr('content') || '').trim();
    if (!content) return;
    if (name === 'robots' && metaRobots === null) metaRobots = content;
    if (/\bnoindex\b/i.test(content)) noindex = true;
  });

  const imgs = $('img');
  let imagesMissingAlt = 0;
  imgs.each((_, el) => {
    const alt = $(el).attr('alt');
    // alt="" is the valid, accessible way to mark a purely decorative image —
    // only a missing alt attribute counts as a problem.
    if (alt === undefined) {
      imagesMissingAlt++;
    }
  });

  const jsonLdTypesSet = new Set<string>();
  const jsonLdDetails: JsonLdEntityDetails = {
    hasAddress: false,
    hasTelephone: false,
    hasOpeningHours: false,
    hasPriceRange: false,
    hasSameAs: false,
    hasFaqPage: false,
    hasGeo: false,
  };
  let jsonLdInvalidCount = 0;
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html() || $(el).text() || '';
    if (!raw.trim()) return;
    try {
      const parsed = JSON.parse(raw);
      collectJsonLdTypesAndDetails(parsed, jsonLdTypesSet, jsonLdDetails);
    } catch {
      jsonLdInvalidCount++;
    }
  });

  const links: ParsedLinks = {
    tel: [],
    mailto: [],
    whatsapp: [],
    messenger: [],
    viber: [],
    facebook: [],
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
  };

  const pushUnique = (arr: string[], value: string) => {
    if (value && !arr.includes(value) && arr.length < 25) {
      arr.push(value);
    }
  };

  const ctaTexts: string[] = [];
  const seenCtas = new Set<string>();

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    const lower = href.toLowerCase();

    if (lower.startsWith('tel:')) pushUnique(links.tel, href);
    else if (lower.startsWith('mailto:')) pushUnique(links.mailto, href);
    else if (lower.startsWith('viber://')) pushUnique(links.viber, href);

    if (/(?:^|\/\/)(?:wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)\b/i.test(href)) {
      pushUnique(links.whatsapp, href);
    }
    if (/(?:^|\/\/)(?:www\.)?(?:m\.me|messenger\.com)\b/i.test(href)) {
      pushUnique(links.messenger, href);
    }
    if (/(?:^|\/\/)(?:www\.|m\.|mbasic\.)?(?:facebook\.com|fb\.com|fb\.me)\b/i.test(href)) {
      pushUnique(links.facebook, href);
    }
    if (/(?:^|\/\/)(?:www\.)?instagram\.com\b/i.test(href)) {
      pushUnique(links.instagram, href);
    }
    if (/(?:^|\/\/)(?:www\.)?tiktok\.com\b/i.test(href)) {
      pushUnique(links.tiktok, href);
    }
    if (/tripadvisor\./i.test(href)) {
      pushUnique(links.tripadvisor, href);
    }
    if (/(?:^|\/\/)(?:www\.)?booking\.com\b/i.test(href)) {
      pushUnique(links.bookingCom, href);
    }
    if (/(?:^|\/\/)(?:www\.)?agoda\.com\b/i.test(href)) {
      pushUnique(links.agoda, href);
    }
    if (/airbnb\./i.test(href)) {
      pushUnique(links.airbnb, href);
    }

    if (/maps\.app\.goo\.gl|goo\.gl\/maps|^https?:\/\/maps\.|^https?:\/\/[^/]+\/maps(?:\/|\?|$)/i.test(href)) {
      pushUnique(links.mapLinks, href);
    }

    // Book-direct classification (see src/audit/bookDirect.ts): the href
    // decides — a bare "Book now" label alone is never proof. The anchor text
    // gates form-service links (a Google Forms link only counts when its
    // label reads like a reservation).
    const anchorText = $(el).text().replace(/\s+/g, ' ').trim();
    const bookDirectClass = classifyBookDirectHref(href, pageUrl ?? null, anchorText);
    if (bookDirectClass.kind === 'onsite') pushUnique(links.onSiteBooking, bookDirectClass.url);
    else if (bookDirectClass.kind === 'engine') pushUnique(links.bookingEngines, bookDirectClass.url);
    else if (bookDirectClass.kind === 'ota-booking') pushUnique(links.otaBooking, bookDirectClass.url);
    else if (bookDirectClass.kind === 'ota-review') pushUnique(links.otaReview, bookDirectClass.url);
    else if (bookDirectClass.kind === 'reservation-form')
      pushUnique(links.reservationForms, bookDirectClass.url);
    else if (bookDirectClass.kind === 'other') pushUnique(links.otherBooking, bookDirectClass.url);

    const visibleText = anchorText;
    const isChatDirectCta =
      CHAT_HREF_CTA_PATTERN.test(href) && visibleText.length > 0 && visibleText.length <= 80;
    const isPatternCta =
      visibleText.length > 0 &&
      visibleText.length <= 40 &&
      !CTA_IGNORE_PATTERN.test(visibleText) &&
      CTA_PATTERN.test(visibleText);
    if ((isPatternCta || isChatDirectCta) && !seenCtas.has(visibleText)) {
      seenCtas.add(visibleText);
      ctaTexts.push(visibleText);
    }
  });

  $('button, [role="button"], input[type="submit"], input[type="button"]').each((_, el) => {
    const raw =
      el.tagName?.toLowerCase() === 'input'
        ? $(el).attr('value') || ''
        : $(el).text() || '';
    const visibleText = raw.replace(/\s+/g, ' ').trim();
    const isPatternCta =
      visibleText.length > 0 &&
      visibleText.length <= 40 &&
      !CTA_IGNORE_PATTERN.test(visibleText) &&
      CTA_PATTERN.test(visibleText);
    if (isPatternCta && !seenCtas.has(visibleText)) {
      seenCtas.add(visibleText);
      ctaTexts.push(visibleText);
    }
  });

  // Booking-engine widgets load from the engine's own domain (iframes, widget
  // scripts, form actions). Only absolute http(s) sources can name an engine.
  $('iframe[src], script[src], form[action]').each((_, el) => {
    const src = ($(el).attr('src') || $(el).attr('action') || '').trim();
    if (!src || !/^https?:\/\//i.test(src)) return;
    try {
      const u = new URL(src, pageUrl && pageUrl.length > 0 ? pageUrl : undefined);
      if (detectBookDirectEngineHost(u.host)) {
        pushUnique(links.bookingEngineWidgets, u.toString());
      }
    } catch {
      // Unresolvable source: not classifiable.
    }
  });

  // Stay-booking forms: a form whose action or fields ask for dates/guests.
  // Field hints are whole-word matched (email_updates is NOT a check-in
  // field), so newsletter signups never read as booking forms.
  let bookingFormCount = 0;
  const bookingFormActions: string[] = [];
  let newsletterFormCount = 0;
  $('form').each((_, el) => {
    const action = ($(el).attr('action') || '').trim();
    const fieldHints = $(el)
      .find('input,select,textarea')
      .map((_i, f) => `${$(f).attr('name') || ''} ${$(f).attr('id') || ''} ${$(f).attr('placeholder') || ''}`)
      .get()
      .join(' ');
    const actionIsBooking = action.length > 0 && isStayBookingPath(action.split('?')[0]);
    if (actionIsBooking || STAY_BOOKING_FIELD_HINTS.test(fieldHints)) {
      bookingFormCount++;
      if (bookingFormActions.length < 5) {
        let display = '(page itself)';
        if (action.length > 0) {
          try {
            display = new URL(action, pageUrl && pageUrl.length > 0 ? pageUrl : undefined).toString();
          } catch {
            display = action;
          }
        }
        bookingFormActions.push(display.length > 160 ? `${display.slice(0, 159)}…` : display);
      }
      return;
    }
    // Newsletter / mailing-list signup forms are neither booking nor enquiry paths.
    const formText = `${fieldHints} ${$(el).text().replace(/\s+/g, ' ').trim().slice(0, 300)}`;
    if (/newsletter|subscrib|\bupdates\b|mailing list|sign[\s_-]?up/i.test(formText)) {
      newsletterFormCount++;
    }
  });

  const formCount = $('form').length;

  return {
    title,
    titleLength: title.length,
    metaDescription,
    metaDescriptionLength: metaDescription.length,
    canonical,
    viewport,
    htmlLang,
    h1Count,
    h2Count,
    headings,
    ogSiteName,
    ogTitle,
    ogDescription,
    ogImage,
    metaRobots,
    noindex,
    imagesTotal: imgs.length,
    imagesMissingAlt,
    jsonLdTypes: Array.from(jsonLdTypesSet),
    jsonLdInvalidCount,
    jsonLdDetails,
    links,
    formCount,
    bookingFormCount,
    bookingFormActions,
    newsletterFormCount,
    ctaTexts: ctaTexts.slice(0, 16),
  };
}

export interface BuildAutomatedFindingsInput {
  isHttps: boolean | null;
  fetchError: string | null;
  homepageUrl?: string | null;
  contentError?: string | null;
  ttfbMs?: number | null;
  ttfbSampleCount?: number;
  parsed: ParsedHtmlFacts | null;
  robotsTxt: { exists: boolean | null; allowsIndexing: boolean | null; reason?: string };
  sitemapXml: { exists: boolean | null; reason?: string };
  speed: SpeedMetrics | null;
  speedReason: string | null;
  xRobotsTag?: string | null;
}

export function buildAutomatedFindings(input: BuildAutomatedFindingsInput): AuditFinding[] {
  const {
    isHttps,
    fetchError,
    contentError,
    ttfbMs,
    ttfbSampleCount,
    parsed,
    robotsTxt,
    sitemapXml,
    speed,
    speedReason,
    xRobotsTag,
    homepageUrl,
  } = input;
  const findings: AuditFinding[] = [];
  const unreachableMsg = contentError || fetchError || 'Page HTML could not be retrieved';
  const speedFallback = speedReason || 'Speed test did not complete';

  // --- SPEED & MOBILE ---
  const hasTtfb = typeof ttfbMs === 'number' && Number.isFinite(ttfbMs);
  const roundedTtfb = hasTtfb ? Math.round(ttfbMs) : null;
  const sampleCount = ttfbSampleCount && ttfbSampleCount > 0 ? ttfbSampleCount : 3;
  findings.push({
    id: 'server-ttfb',
    category: 'speed',
    label: 'Server response time (TTFB)',
    status:
      roundedTtfb === null
        ? 'unknown'
        : roundedTtfb <= 800
        ? 'pass'
        : roundedTtfb <= 1800
        ? 'warn'
        : 'fail',
    evidence:
      roundedTtfb !== null
        ? `Median TTFB ${roundedTtfb} ms (${sampleCount} requests)`
        : unreachableMsg,
    fix: 'Enable full-page server caching, optimize slow backend queries, or use a nearby CDN.',
    businessImpact:
      'Slow initial server responses delay every screen before photos or booking buttons can even load.',
    weight: 2,
  });
  const perfScore = speed?.scores.performance ?? null;
  findings.push({
    id: 'speed-performance',
    category: 'speed',
    label: 'Mobile performance score',
    status:
      perfScore === null
        ? 'unknown'
        : perfScore >= 80
        ? 'pass'
        : perfScore >= 50
        ? 'warn'
        : 'fail',
    evidence: perfScore === null ? speedFallback : `Performance ${perfScore}/100`,
    fix: 'Compress hero images, defer non-critical scripts, and enable server caching.',
    businessImpact:
      'Slow mobile pages make impatient visitors tap the back button before reading your offer.',
    weight: 4,
  });

  const lcpSec = speed?.lcpMs !== null && speed?.lcpMs !== undefined ? speed.lcpMs / 1000 : null;
  findings.push({
    id: 'speed-lcp',
    category: 'speed',
    label: 'Main content load time (LCP)',
    status:
      lcpSec === null
        ? 'unknown'
        : lcpSec <= 2.5
        ? 'pass'
        : lcpSec <= 4.0
        ? 'warn'
        : 'fail',
    evidence: lcpSec === null ? speedFallback : `LCP ${lcpSec.toFixed(1)} s`,
    fix: 'Optimize above-the-fold images and serve preloaded fonts so the main headline appears within 2.5 seconds.',
    businessImpact:
      'When the main screen takes over 4 seconds to appear, prospects abandon the site before seeing your call to action.',
    weight: 5,
  });

  const cls = speed?.cls ?? null;
  findings.push({
    id: 'speed-cls',
    category: 'speed',
    label: 'Visual stability (CLS)',
    status:
      cls === null ? 'unknown' : cls <= 0.1 ? 'pass' : cls <= 0.25 ? 'warn' : 'fail',
    evidence: cls === null ? speedFallback : `CLS ${cls.toFixed(2)}`,
    fix: 'Set explicit width and height attributes on all images, embeds, and banners.',
    businessImpact:
      'Jumping buttons and shifting layouts frustrate mobile visitors trying to tap your booking link.',
    weight: 2,
  });

  const tbtMs = speed?.tbtMs ?? null;
  findings.push({
    id: 'speed-tbt',
    category: 'speed',
    label: 'Page responsiveness (TBT)',
    status:
      tbtMs === null ? 'unknown' : tbtMs <= 200 ? 'pass' : tbtMs <= 600 ? 'warn' : 'fail',
    evidence: tbtMs === null ? speedFallback : `TBT ${Math.round(tbtMs)} ms`,
    fix: 'Trim heavy third-party widgets and chat scripts that lock up the browser on initial load.',
    businessImpact:
      'Unresponsive buttons make visitors think the booking form or menu is broken.',
    weight: 2,
  });

  const totalBytes = speed?.totalByteWeight ?? null;
  const totalMb = totalBytes !== null ? totalBytes / (1024 * 1024) : null;
  findings.push({
    id: 'speed-page-weight',
    category: 'speed',
    label: 'Total mobile page weight',
    status:
      totalMb === null
        ? 'unknown'
        : totalMb <= 1.5
        ? 'pass'
        : totalMb <= 3.0
        ? 'warn'
        : 'fail',
    evidence: totalMb === null ? speedFallback : `Page weight ${totalMb.toFixed(2)} MB`,
    fix: 'Convert uncompressed photos to WebP/AVIF and remove unused videos or scripts under 1.5 MB total.',
    businessImpact:
      'Heavy multi-megabyte pages stall on mobile data connections common among travelers.',
    weight: 3,
  });

  findings.push({
    id: 'mobile-viewport',
    category: 'speed',
    label: 'Mobile viewport tag present',
    status: !parsed
      ? 'unknown'
      : parsed.viewport && /width\s*=\s*device-width/i.test(parsed.viewport)
      ? 'pass'
      : parsed.viewport
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : parsed.viewport
      ? `Viewport: ${parsed.viewport}`
      : 'No <meta name="viewport"> tag',
    fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the document head.',
    businessImpact:
      'Without a mobile viewport tag, smartphone users must pinch and zoom tiny desktop text.',
    weight: 4,
  });

  findings.push({
    id: 'speed-images-alt',
    category: 'seo',
    label: 'Image alt descriptions',
    status: !parsed
      ? 'unknown'
      : parsed.imagesTotal === 0 || parsed.imagesMissingAlt === 0
      ? 'pass'
      : parsed.imagesMissingAlt <= Math.max(2, Math.floor(parsed.imagesTotal * 0.2))
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : `${parsed.imagesMissingAlt} of ${parsed.imagesTotal} images missing alt text`,
    fix: 'Write concise descriptive alt attributes for every photo showcasing rooms, dishes, or services.',
    businessImpact:
      'Missing image descriptions hurt accessibility and prevent your photos from appearing in image search.',
    weight: 2,
  });

  // --- ON-PAGE SEO & STRUCTURED DATA ---
  const headerNoindex = typeof xRobotsTag === 'string' && /\bnoindex\b/i.test(xRobotsTag);
  const metaNoindex = parsed?.noindex === true;
  const canAssessNoindex = Boolean(parsed) || typeof xRobotsTag === 'string';
  const noindexSources: string[] = [];
  if (metaNoindex) {
    noindexSources.push(
      parsed?.metaRobots ? `meta robots tag (${parsed.metaRobots})` : 'meta robots/googlebot tag'
    );
  }
  if (headerNoindex) {
    noindexSources.push(`X-Robots-Tag header (${xRobotsTag})`);
  }
  findings.push({
    id: 'seo-noindex',
    category: 'seo',
    label: 'Page not blocked by noindex',
    status: !canAssessNoindex ? 'unknown' : noindexSources.length > 0 ? 'fail' : 'pass',
    evidence: !canAssessNoindex
      ? unreachableMsg
      : noindexSources.length > 0
      ? `Search indexing blocked by ${noindexSources.join(' and ')}`
      : 'No noindex directive in meta robots, meta googlebot, or X-Robots-Tag header',
    fix: 'Remove the noindex directive from the meta robots / X-Robots-Tag so search engines can index this page.',
    businessImpact:
      'A noindex directive removes the page from Google and AI search results entirely — nothing else on the scorecard matters while it is present.',
    weight: 5,
  });

  findings.push({
    id: 'seo-title-length',
    category: 'seo',
    label: 'Page title length (30–60 chars)',
    status: !parsed
      ? 'unknown'
      : parsed.titleLength >= 30 && parsed.titleLength <= 60
      ? 'pass'
      : parsed.titleLength > 0 && parsed.titleLength <= 75
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : parsed.titleLength === 0
      ? 'Title tag missing (0 chars)'
      : `${parsed.titleLength} chars ("${parsed.title.slice(0, 48)}${parsed.title.length > 48 ? '...' : ''}")`,
    fix: 'Write a clear 30–60 character page title naming your business, primary offer, and location.',
    businessImpact:
      'The page title is the first line prospects see in search results before deciding to click.',
    weight: 4,
  });

  findings.push({
    id: 'seo-meta-description',
    category: 'seo',
    label: 'Meta description length (70–160 chars)',
    status: !parsed
      ? 'unknown'
      : parsed.metaDescriptionLength >= 70 && parsed.metaDescriptionLength <= 160
      ? 'pass'
      : parsed.metaDescriptionLength > 0 && parsed.metaDescriptionLength <= 200
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : parsed.metaDescriptionLength === 0
      ? 'Meta description missing (0 chars)'
      : `${parsed.metaDescriptionLength} chars`,
    fix: 'Add a 70–160 character meta description summarizing why customers should book directly with you.',
    businessImpact:
      'Without a tailored summary, search engines display random page snippets that fail to sell your value.',
    weight: 3,
  });

  findings.push({
    id: 'seo-h1-single',
    category: 'seo',
    label: 'Single main headline (H1)',
    status: !parsed
      ? 'unknown'
      : parsed.h1Count === 1
      ? 'pass'
      : parsed.h1Count > 1
      ? 'warn'
      : 'fail',
    evidence: !parsed ? unreachableMsg : `${parsed.h1Count} H1 tags, ${parsed.h2Count} H2 tags`,
    fix: 'Use one clear H1 headline at the top of the page stating what you offer and where you serve.',
    businessImpact:
      'Search engines and hurried visitors rely on one clear main headline to understand what you do immediately.',
    weight: 3,
  });

  findings.push({
    id: 'seo-canonical',
    category: 'seo',
    label: 'Canonical URL tag',
    status: !parsed ? 'unknown' : parsed.canonical ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : parsed.canonical
      ? `Canonical: ${parsed.canonical}`
      : 'No <link rel="canonical"> tag',
    fix: 'Add a self-referencing canonical link tag pointing to your preferred primary URL.',
    businessImpact:
      'Missing canonical tags can split authority across duplicate www, trailing-slash, or tracking URLs.',
    weight: 2,
  });

  findings.push({
    id: 'seo-https',
    category: 'seo',
    label: 'HTTPS secure connection',
    status: isHttps === null ? 'unknown' : isHttps ? 'pass' : 'fail',
    evidence: isHttps === null ? unreachableMsg : isHttps ? 'HTTPS active' : 'Not served over HTTPS',
    fix: 'Install an SSL certificate and redirect all HTTP traffic permanently to HTTPS.',
    businessImpact:
      'Browsers warn visitors "Not Secure" on non-HTTPS sites, scaring away customers before they submit inquiries.',
    weight: 5,
  });

  findings.push({
    id: 'seo-robots',
    category: 'seo',
    label: 'robots.txt crawlable',
    status:
      robotsTxt.exists === null
        ? 'unknown'
        : robotsTxt.allowsIndexing === false
        ? 'fail'
        : 'pass',
    evidence:
      robotsTxt.exists === null
        ? robotsTxt.reason || 'robots.txt could not be checked'
        : robotsTxt.allowsIndexing === false
        ? 'robots.txt contains blanket Disallow: /'
        : robotsTxt.exists
        ? 'robots.txt present and allows indexing'
        : 'No robots.txt (crawlers are allowed by default)',
    fix:
      robotsTxt.allowsIndexing === false
        ? 'Remove the blanket "Disallow: /" rule in robots.txt so search engines can index your site.'
        : 'Keep crawlers allowed (optional: add a /robots.txt referencing your sitemap.xml URL).',
    businessImpact:
      robotsTxt.allowsIndexing === false
        ? 'A blanket Disallow rule hides your entire website from search results.'
        : 'Search engines can crawl and index your pages normally.',
    weight: robotsTxt.allowsIndexing === false ? 5 : 1,
  });

  findings.push({
    id: 'seo-sitemap',
    category: 'seo',
    label: 'sitemap.xml present',
    status: sitemapXml.exists === null ? 'unknown' : sitemapXml.exists ? 'pass' : 'fail',
    evidence:
      sitemapXml.exists === null
        ? sitemapXml.reason || 'sitemap.xml could not be checked'
        : sitemapXml.exists
        ? 'sitemap.xml detected'
        : 'No /sitemap.xml found',
    fix: 'Generate and publish an XML sitemap at /sitemap.xml listing every core service and booking page.',
    businessImpact:
      'Without a sitemap, new offers, rooms, or seasonal packages take much longer to be discovered.',
    weight: 2,
  });

  findings.push({
    id: 'seo-jsonld-present',
    category: 'seo',
    label: 'Structured data (JSON-LD) present',
    status: !parsed
      ? 'unknown'
      : parsed.jsonLdTypes.length > 0 && parsed.jsonLdInvalidCount === 0
      ? 'pass'
      : parsed.jsonLdTypes.length > 0 && parsed.jsonLdInvalidCount > 0
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : parsed.jsonLdTypes.length === 0 && parsed.jsonLdInvalidCount === 0
      ? 'No JSON-LD blocks detected'
      : parsed.jsonLdInvalidCount > 0
      ? `${parsed.jsonLdInvalidCount} invalid JSON-LD block(s); valid types: ${parsed.jsonLdTypes.join(', ') || 'none'}`
      : `Valid JSON-LD types: ${parsed.jsonLdTypes.join(', ')}`,
    fix: 'Embed valid Schema JSON-LD on your homepage describing your business, hours, address, and FAQs.',
    businessImpact:
      'Search engines and AI assistants rely on structured JSON-LD to quote verified hours, location, and services.',
    weight: 4,
  });

  const matchingBusinessTypes =
    parsed?.jsonLdTypes.filter((t) => BUSINESS_SCHEMA_TYPES.has(t)) || [];
  findings.push({
    id: 'seo-jsonld-business-type',
    category: 'seo',
    label: 'Business schema @type configured',
    status: !parsed
      ? 'unknown'
      : matchingBusinessTypes.length > 0
      ? 'pass'
      : parsed.jsonLdTypes.length > 0
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : matchingBusinessTypes.length > 0
      ? `Business @type: ${matchingBusinessTypes.join(', ')}`
      : parsed.jsonLdTypes.length > 0
      ? `Found only generic @type (${parsed.jsonLdTypes.join(', ')})`
      : 'No business @type found',
    fix: 'Set JSON-LD @type to your specific business schema (e.g. LocalBusiness, Hotel, Restaurant, MedicalClinic).',
    businessImpact:
      'Generic WebSite schema alone does not identify your physical location or booking category.',
    weight: 3,
  });

  findings.push({
    id: 'seo-og-tags',
    category: 'seo',
    label: 'Open Graph social preview (og:title & og:image)',
    status: !parsed
      ? 'unknown'
      : parsed.ogTitle && parsed.ogImage
      ? 'pass'
      : parsed.ogTitle || parsed.ogImage
      ? 'warn'
      : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : `og:title=${parsed.ogTitle ? 'yes' : 'no'}, og:image=${parsed.ogImage ? 'yes' : 'no'}`,
    fix: 'Add og:title, og:description, and a high-resolution og:image so shared links show rich previews.',
    businessImpact:
      'Plain links without preview photos get far fewer clicks when shared in Messenger, WhatsApp, or Facebook.',
    weight: 2,
  });

  findings.push({
    id: 'seo-html-lang',
    category: 'seo',
    label: 'HTML language attribute set',
    status: !parsed ? 'unknown' : parsed.htmlLang ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : parsed.htmlLang
      ? `lang="${parsed.htmlLang}"`
      : 'Missing lang attribute on <html>',
    fix: 'Add lang="en" (or primary site language) to the root <html> element.',
    businessImpact:
      'Screen readers and translation tools need the page language declared to assist international guests.',
    weight: 1,
  });

  // --- CONTACT & CONVERSION ---
  const telCount = parsed?.links.tel.length ?? 0;
  findings.push({
    id: 'contact-tel',
    category: 'contact',
    label: 'Click-to-call (tel:) link',
    status: !parsed ? 'unknown' : telCount > 0 ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : telCount > 0
      ? `${telCount} tel: link(s) (${parsed.links.tel[0]})`
      : 'No clickable tel: link found',
    fix: 'Wrap your main phone number in a clickable <a href="tel:..."> link in the header and footer.',
    businessImpact:
      'Mobile callers leave when they have to copy-paste or manually dial plain-text phone numbers.',
    weight: 3,
  });

  const waCount = parsed?.links.whatsapp.length ?? 0;
  const msgCount = parsed?.links.messenger.length ?? 0;
  const viberCount = parsed?.links.viber.length ?? 0;
  const totalChatLinks = waCount + msgCount + viberCount;
  findings.push({
    id: 'contact-messaging',
    category: 'contact',
    label: 'Direct messaging link (WhatsApp / Messenger / Viber)',
    status: !parsed ? 'unknown' : totalChatLinks > 0 ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : totalChatLinks > 0
      ? `WhatsApp=${waCount}, Messenger=${msgCount}, Viber=${viberCount}`
      : 'No WhatsApp, Messenger, or Viber link detected',
    fix: 'Add a prominent WhatsApp, Messenger, or Viber chat button for instant pre-booking questions.',
    businessImpact:
      'Local buyers strongly prefer quick chat over email forms and drop off if no chat app link is visible.',
    weight: 5,
  });

  const ctaCount = parsed?.ctaTexts.length ?? 0;
  findings.push({
    id: 'contact-booking-cta',
    category: 'contact',
    label: 'Clear booking / contact call-to-action',
    status: !parsed ? 'unknown' : ctaCount > 0 ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : ctaCount > 0
      ? `Matched: ${parsed.ctaTexts.join(', ')}`
      : 'No matching booking or contact call-to-action text found',
    fix: 'Place a high-contrast "Book Now" or "Contact Us" button or chat link above the fold.',
    businessImpact:
      'Visitors hesitate or bounce when the primary next step to reserve or contact you is buried.',
    weight: 5,
  });

  const hasBookingOtaLink =
    (parsed?.links.bookingCom.length ?? 0) +
      (parsed?.links.agoda.length ?? 0) +
      (parsed?.links.airbnb.length ?? 0) >
    0;
  const hasFormOrBooking =
    (parsed?.formCount ?? 0) > 0 || ctaCount > 0 || hasBookingOtaLink;
  findings.push({
    id: 'contact-form-or-booking',
    category: 'contact',
    label: 'Lead capture form or booking path present',
    status: !parsed ? 'unknown' : hasFormOrBooking ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : `${parsed.formCount} <form> element(s), ${ctaCount} booking CTA(s)`,
    fix: 'Embed a simple 3-field inquiry or direct booking widget so after-hours visitors can convert.',
    businessImpact:
      'Without an online form or booking path, overnight and weekend traffic turns into lost inquiries.',
    weight: 3,
  });

  // "Can a guest book direct?" — homepage-only basis here; the sampled-page
  // evidence is merged in serverAudit once verification has completed.
  findings.push(
    buildBookDirectFinding({
      homepage: {
        url: homepageUrl ?? null,
        readable: !!parsed,
        facts: parsed ? collectBookDirectFacts(parsed, homepageUrl ?? null) : null,
      },
      sampled: [],
    })
  );

  // --- SOCIAL PROFILE LINKS ON SITE ---
  const fbSite = parsed?.links.facebook.length ?? 0;
  const igSite = parsed?.links.instagram.length ?? 0;
  const ttSite = parsed?.links.tiktok.length ?? 0;
  const totalSocialOnSite = fbSite + igSite + ttSite;
  findings.push({
    id: 'social-profile-links',
    category: 'social',
    label: 'Social profile links on website',
    status: !parsed ? 'unknown' : totalSocialOnSite > 0 ? 'pass' : 'fail',
    evidence: !parsed
      ? unreachableMsg
      : totalSocialOnSite > 0
      ? `Facebook=${fbSite}, Instagram=${igSite}, TikTok=${ttSite}`
      : 'No Facebook, Instagram, or TikTok links found',
    fix: 'Link verified Facebook, Instagram, or TikTok profiles cleanly in the site footer.',
    businessImpact:
      'Linking active social profiles lets cautious visitors verify recent activity and real customer photos.',
    weight: 2,
  });

  return findings;
}
