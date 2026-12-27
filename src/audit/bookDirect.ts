import type { AuditFinding, ParsedHtmlFacts } from './types';

/**
 * "Can a guest book direct?" — Contact & Conversion check.
 *
 * Looks at the homepage and the pages already sampled (no extra crawling):
 * classifies the booking-related links each audited page contains and turns
 * them into one finding. A bare "Book now" label is never proof — the href
 * decides where the booking really happens.
 */

export interface BookDirectPageFacts {
  /** Same-origin links to booking/reservation pages (absolute URLs where the page URL is known). */
  directPages: string[];
  /** Booking-form actions (absolute URLs where the page URL is known). */
  bookingFormActions: string[];
  /** Recognised booking engines (Cloudbeds, Little Hotelier, SiteMinder, Beds24, ...). */
  engines: Array<{ name: string; url: string }>;
  /** Third-party (OTA) booking links from the named OTA list. */
  otaBooking: Array<{ name: string; url: string }>;
  /** OTA review/ratings pages — evidence only, never a booking path. */
  otaReview: Array<{ name: string; url: string }>;
  /** Booking-ish links that point to an unrecognised external site or an in-page anchor. */
  otherBooking: string[];
  /** Direct enquiry channels found (WhatsApp, Messenger, Viber, phone, email, on-site enquiry form). */
  enquiry: string[];
  /** True when the page text or JSON-LD shows the business offers accommodation. */
  lodging: boolean;
}

export interface BookDirectPageInput {
  url: string | null;
  /** False when the page was blocked, unreadable, or never fetched. */
  readable: boolean;
  facts: BookDirectPageFacts | null;
  /** Human label used in evidence, e.g. "the homepage" or "the page /tours". */
  label?: string;
}

const MAX_LISTED_LINKS = 3;
const MAX_LISTED_REVIEW_LINKS = 2;
const MAX_LISTED_OTHER_LINKS = 2;
const MAX_LISTED_ENQUIRY = 4;
const MAX_CAPTURED_LINKS = 5;
const MAX_URL_LENGTH = 160;

function truncateUrl(url: string): string {
  return url.length > MAX_URL_LENGTH ? `${url.slice(0, MAX_URL_LENGTH - 1)}…` : url;
}

function pagePathLabel(url: string | null): string {
  if (!url) return 'the homepage';
  try {
    const u = new URL(url);
    return `${u.pathname || '/'}${u.search}`.replace(/\/$/, '') || '/';
  } catch {
    return url.length > 48 ? `${url.slice(0, 45)}…` : url;
  }
}

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

function domainIs(host: string, domain: string): boolean {
  const clean = stripWww(host);
  return clean === domain || clean.endsWith(`.${domain}`);
}

function labelIs(host: string, label: string): boolean {
  return stripWww(host).split('.').includes(label);
}

/**
 * Known booking engines (guest-facing booking pages). The named list is
 * open-ended ("e.g."), so the four named engines are included with their
 * guest-facing domains. Host matching is exact registrable-domain based —
 * note `book-direct.online` (Little Hotelier) and `book-directonline.com`
 * (SiteMinder) are different providers and must not collide.
 */
const BOOKING_ENGINE_DOMAINS: Array<{ name: string; domains: string[] }> = [
  { name: 'Cloudbeds', domains: ['cloudbeds.com'] },
  { name: 'Little Hotelier', domains: ['littlehotelier.com', 'book-direct.online'] },
  { name: 'SiteMinder', domains: ['direct-book.com', 'book-directonline.com'] },
  { name: 'Beds24', domains: ['beds24.com'] },
];

/** Third-party booking sites — a business whose only booking path lands here cannot take direct bookings. */
const OTA_HOSTS: Array<{ name: string; match: (host: string) => boolean }> = [
  { name: 'Agoda', match: (h) => domainIs(h, 'agoda.com') },
  { name: 'Booking.com', match: (h) => domainIs(h, 'booking.com') },
  { name: 'Airbnb', match: (h) => labelIs(h, 'airbnb') },
  { name: 'Expedia', match: (h) => labelIs(h, 'expedia') },
  { name: 'Traveloka', match: (h) => labelIs(h, 'traveloka') },
  { name: 'Trip.com', match: (h) => labelIs(h, 'trip') },
  { name: 'Hostelworld', match: (h) => domainIs(h, 'hostelworld.com') },
  { name: 'Klook', match: (h) => labelIs(h, 'klook') },
];

function detectEngine(host: string): string | null {
  for (const engine of BOOKING_ENGINE_DOMAINS) {
    if (engine.domains.some((d) => domainIs(host, d))) return engine.name;
  }
  return null;
}

function detectOta(host: string): string | null {
  for (const ota of OTA_HOSTS) {
    if (ota.match(host)) return ota.name;
  }
  return null;
}

/** Booking/reservation path segments. Deliberately excludes "book a call / a tour / a table" style slugs. */
const BOOKING_PATH_SEGMENTS = new Set([
  'book',
  'booking',
  'bookings',
  'book-now',
  'book-online',
  'book-direct',
  'book-room',
  'book-rooms',
  'book-stay',
  'book-your-stay',
  'reserve',
  'reservation',
  'reservations',
  'availability',
  'check-rates',
  'room-rates',
]);

const NON_STAY_BOOKING_HINT = /call|consult|meeting|demo|appointment|interview|table|tour/i;

function isBookingPath(pathname: string): boolean {
  return pathname
    .split('/')
    .filter(Boolean)
    .some((rawSeg) => {
      const seg = rawSeg.toLowerCase().replace(/\.html?$/, '');
      return BOOKING_PATH_SEGMENTS.has(seg) && !NON_STAY_BOOKING_HINT.test(seg);
    });
}

/** OTA review/rating pages are not booking paths. */
function isReviewPath(pathname: string): boolean {
  return pathname
    .split('/')
    .filter(Boolean)
    .some((rawSeg) => /^(?:showuser)?reviews?(?:list)?$|^ratings?$/.test(rawSeg.toLowerCase()));
}

const LODGING_JSONLD_TYPES =
  /hotel|hostel|motel|resort|lodgingbusiness|bedandbreakfast|vacationrental|accommodation|apartment|guesthouse|homestay|inn|lodge|campground|glamping/i;

const LODGING_TEXT_WORDS =
  /\b(hotels?|hostels?|resorts?|motels?|lodges?|villas?|cabins?|guest ?houses?|homestays?|bed ?(?:and|&|n) ?breakfast|b&b|bnb|accommodations?|place to stay|where to stay|stay with us|book your (?:stay|room|villa|cottage)|vacation rentals?|glamping|beach ?houses?|rest ?houses?)\b|\binns?\b/i;

function pageUrlHost(pageUrl: string | null | undefined): string | null {
  if (!pageUrl) return null;
  try {
    return new URL(pageUrl).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

function resolveAgainst(href: string, pageUrl: string | null | undefined): URL | null {
  try {
    return new URL(href, pageUrl && pageUrl.length > 0 ? pageUrl : undefined);
  } catch {
    return null;
  }
}

function sameOrigin(hrefUrl: URL | null, pageUrl: string | null | undefined): boolean {
  const host = pageUrlHost(pageUrl);
  if (!host || !hrefUrl) return false;
  return stripWww(hrefUrl.host) === stripWww(host);
}

export function isLodgingJsonLdType(type: string): boolean {
  return LODGING_JSONLD_TYPES.test(type);
}

/** Booking/reservation path detection, shared with the HTML parser (form actions). */
export function isStayBookingPath(pathname: string): boolean {
  return isBookingPath(pathname);
}

/** Stay-booking form field hints (dates / guests), shared with the HTML parser. */
export const STAY_BOOKING_FIELD_HINTS =
  /(check[\s_-]?in|check[\s_-]?out|arrival|departure|date[\s_-]?(?:from|to|in|out)|dates|adults?|guests?|num[\s_-]?guests?|pax|children|occupancy)/i;

export type BookDirectHrefClass =
  | { kind: 'engine'; name: string; url: string }
  | { kind: 'ota-booking'; name: string; url: string }
  | { kind: 'ota-review'; name: string; url: string }
  | { kind: 'onsite'; url: string }
  | { kind: 'other'; url: string }
  | { kind: 'none' };

/**
 * Classify a single href. `pageUrl` resolves relative hrefs and proves
 * same-origin booking pages; without it, relative hrefs still count as
 * on-site and absolute links can never be proven on-site.
 */
export function classifyBookDirectHref(
  rawHref: string,
  pageUrl: string | null | undefined
): BookDirectHrefClass {
  const href = rawHref.trim();
  if (!href || href.startsWith('javascript:')) return { kind: 'none' };
  if (href.startsWith('tel:') || href.startsWith('mailto:')) return { kind: 'none' };

  const absolute = resolveAgainst(href, pageUrl ?? null);
  const host = absolute?.host.toLowerCase() ?? null;
  const isRelative = !/^https?:\/\//i.test(href) && !href.startsWith('//');

  // Known booking engine
  const engineName = host ? detectEngine(host) : null;
  if (engineName && absolute) {
    return { kind: 'engine', name: engineName, url: truncateUrl(absolute.toString()) };
  }

  // Third-party OTA links: booking paths vs review-only pages
  const otaName = host ? detectOta(host) : null;
  if (otaName && absolute) {
    const path = `${absolute.pathname}${absolute.search}`;
    if (isReviewPath(path)) {
      return { kind: 'ota-review', name: otaName, url: truncateUrl(absolute.toString()) };
    }
    return { kind: 'ota-booking', name: otaName, url: truncateUrl(absolute.toString()) };
  }

  // On-site booking pages: relative hrefs are same-origin by definition
  const path = absolute ? absolute.pathname : href.split('#')[0].split('?')[0];
  if (isBookingPath(path) && (isRelative || sameOrigin(absolute, pageUrl))) {
    return { kind: 'onsite', url: truncateUrl(absolute ? absolute.toString() : href) };
  }

  // In-page anchors like "#book" cannot be verified as a booking page
  if (href.startsWith('#') && isBookingPath(href.slice(1))) {
    return { kind: 'other', url: truncateUrl(href) };
  }

  // Booking-ish path on an unrecognised external site: neither provably
  // direct nor a named OTA — evidence only, never a pass or fail signal.
  if (host && isBookingPath(path) && absolute) {
    return { kind: 'other', url: truncateUrl(absolute.toString()) };
  }

  return { kind: 'none' };
}

/** Detect a booking engine from any loaded resource host (iframe/script/form sources). */
export function detectBookDirectEngineHost(host: string | null | undefined): string | null {
  return host ? detectEngine(host.toLowerCase()) : null;
}

/**
 * Classify one audited page from its parsed facts. `pageUrl` resolves relative
 * hrefs and detects same-origin booking pages; when unknown, relative hrefs
 * still count as same-origin and absolute links cannot be proven on-site.
 */
export function collectBookDirectFacts(
  parsed: ParsedHtmlFacts,
  pageUrl: string | null | undefined
): BookDirectPageFacts {
  const links = parsed.links;
  const directPages: string[] = [];
  const engines: Array<{ name: string; url: string }> = [];
  const otaBooking: Array<{ name: string; url: string }> = [];
  const otaReview: Array<{ name: string; url: string }> = [];
  const otherBooking: string[] = [];

  const pushBounded = <T,>(arr: T[], value: T): void => {
    if (
      arr.length < MAX_CAPTURED_LINKS &&
      !arr.some((v) => JSON.stringify(v) === JSON.stringify(value))
    ) {
      arr.push(value);
    }
  };

  const absorb = (cls: BookDirectHrefClass): void => {
    switch (cls.kind) {
      case 'engine':
        pushBounded(engines, { name: cls.name, url: cls.url });
        break;
      case 'ota-booking':
        pushBounded(otaBooking, { name: cls.name, url: cls.url });
        break;
      case 'ota-review':
        pushBounded(otaReview, { name: cls.name, url: cls.url });
        break;
      case 'onsite':
        pushBounded(directPages, cls.url);
        break;
      case 'other':
        pushBounded(otherBooking, cls.url);
        break;
      default:
        break;
    }
  };

  // Booking-classified hrefs captured by the parser (already resolved where possible)
  for (const href of links.onSiteBooking) absorb(classifyBookDirectHref(href, pageUrl));
  for (const href of links.bookingEngines) absorb(classifyBookDirectHref(href, pageUrl));
  for (const href of links.otaBooking) absorb(classifyBookDirectHref(href, pageUrl));
  for (const href of links.otaReview) absorb(classifyBookDirectHref(href, pageUrl));
  for (const href of links.otherBooking) absorb(classifyBookDirectHref(href, pageUrl));
  // Compatibility OTA arrays the parser keeps for the older findings
  for (const href of [...links.bookingCom, ...links.agoda, ...links.airbnb]) {
    absorb(classifyBookDirectHref(href, pageUrl));
  }
  // TripAdvisor is a review site: evidence only, never a booking path
  for (const href of links.tripadvisor) {
    pushBounded(otaReview, { name: 'TripAdvisor', url: truncateUrl(href) });
  }

  // Engine widgets load from the engine's domain via iframe/script/form sources
  for (const src of links.bookingEngineWidgets) {
    const resolved = resolveAgainst(src, pageUrl ?? null);
    const engineName = detectBookDirectEngineHost(resolved?.host);
    if (engineName && resolved) {
      pushBounded(engines, { name: engineName, url: truncateUrl(resolved.toString()) });
    }
  }

  const enquiry: string[] = [];
  if (links.whatsapp.length > 0) enquiry.push(`WhatsApp link (${truncateUrl(links.whatsapp[0])})`);
  if (links.messenger.length > 0) enquiry.push(`Messenger link (${truncateUrl(links.messenger[0])})`);
  if (links.viber.length > 0) enquiry.push(`Viber link (${truncateUrl(links.viber[0])})`);
  if (links.tel.length > 0) enquiry.push(`phone link (${truncateUrl(links.tel[0])})`);
  if (links.mailto.length > 0) enquiry.push(`email link (${truncateUrl(links.mailto[0])})`);
  if (parsed.formCount > 0 && parsed.bookingFormCount === 0) {
    enquiry.push('on-site enquiry form');
  }

  const lodging =
    parsed.jsonLdTypes.some((t) => isLodgingJsonLdType(t)) ||
    LODGING_TEXT_WORDS.test(
      [
        parsed.title,
        parsed.ogSiteName,
        parsed.ogTitle,
        parsed.ogDescription,
        parsed.metaDescription,
        ...parsed.headings.slice(0, 8),
      ]
        .filter(Boolean)
        .join(' ')
    );

  return {
    directPages,
    bookingFormActions: parsed.bookingFormActions.slice(0, MAX_CAPTURED_LINKS).map(truncateUrl),
    engines,
    otaBooking,
    otaReview,
    otherBooking,
    enquiry: enquiry.slice(0, MAX_LISTED_ENQUIRY),
    lodging,
  };
}

function listFactsForPage(facts: BookDirectPageFacts): string[] {
  const items: string[] = [];
  const directBits = [
    ...facts.directPages.slice(0, MAX_LISTED_LINKS).map((u) => `on-site booking page ${u}`),
    ...facts.bookingFormActions
      .slice(0, MAX_LISTED_LINKS)
      .map((a) => `on-site booking form (action ${a})`),
    ...facts.engines.slice(0, MAX_LISTED_LINKS).map((e) => `booking engine ${e.name} (${e.url})`),
  ];
  if (directBits.length > 0) items.push(`direct booking: ${directBits.join(', ')}`);

  if (facts.otaBooking.length > 0) {
    items.push(
      `third-party booking links: ${facts.otaBooking
        .slice(0, MAX_LISTED_LINKS)
        .map((o) => `${o.name} (${o.url})`)
        .join(', ')}${facts.otaBooking.length > MAX_LISTED_LINKS ? ', …' : ''}`
    );
  }
  if (facts.otaReview.length > 0) {
    items.push(
      `review pages (not booking paths): ${facts.otaReview
        .slice(0, MAX_LISTED_REVIEW_LINKS)
        .map((r) => `${r.name} (${r.url})`)
        .join(', ')}`
    );
  }
  if (facts.otherBooking.length > 0) {
    items.push(
      `unrecognised booking links: ${facts.otherBooking.slice(0, MAX_LISTED_OTHER_LINKS).join(', ')}`
    );
  }
  if (facts.enquiry.length > 0) items.push(`enquiry channels: ${facts.enquiry.join(', ')}`);
  return items;
}

function buildEvidence(pages: Array<BookDirectPageInput & { label: string }>): string {
  const fragments: string[] = [];
  let totalLength = 0;
  for (const page of pages) {
    if (!page.facts) continue;
    const items = listFactsForPage(page.facts);
    if (items.length === 0) continue;
    const fragment = `On ${page.label}${page.url ? ` (${page.url})` : ''}: ${items.join('; ')}`;
    if (totalLength + fragment.length > 1100) {
      fragments.push('…');
      break;
    }
    totalLength += fragment.length;
    fragments.push(fragment);
  }
  return fragments.join(' ');
}

export function buildBookDirectFinding(pages: {
  homepage: BookDirectPageInput;
  sampled: BookDirectPageInput[];
}): AuditFinding {
  const { homepage, sampled } = pages;
  const labeledPages: Array<BookDirectPageInput & { label: string }> = [
    { ...homepage, label: homepage.label ?? 'the homepage' },
    ...sampled.map((p) => ({ ...p, label: p.label ?? `the page ${pagePathLabel(p.url)}` })),
  ];
  const allPages: BookDirectPageInput[] = [homepage, ...sampled];

  const label = 'Guests can book direct on the website';
  const category = 'contact' as const;
  const weight = 5;

  if (!homepage.readable || !homepage.facts) {
    return {
      id: 'contact-book-direct',
      category,
      label,
      status: 'unknown',
      evidence: `The homepage was blocked or could not be read, so the book-direct check could not run.${
        sampled.length > 0 ? ' Sampled pages alone cannot answer it.' : ''
      }`,
      fix: 'Once the website can be checked, add a clear way for guests to book on the site itself — a booking page, a dates-and-guests form, or your booking engine.',
      businessImpact:
        'Guests who can finish a booking on your own website book their stay with you directly instead of through a third-party platform.',
      weight,
    };
  }

  const hasDirect = allPages.some(
    (p) =>
      !!p.facts &&
      (p.facts.directPages.length > 0 ||
        p.facts.bookingFormActions.length > 0 ||
        p.facts.engines.length > 0)
  );
  const hasOtaBooking = allPages.some((p) => (p.facts?.otaBooking.length ?? 0) > 0);
  const hasEnquiry = allPages.some((p) => (p.facts?.enquiry.length ?? 0) > 0);
  const hasOtherBooking = allPages.some((p) => (p.facts?.otherBooking.length ?? 0) > 0);
  const lodging = allPages.some((p) => p.facts?.lodging === true);

  const evidence = buildEvidence(labeledPages) || 'No booking-related links found.';

  // Never fail a non-lodging business.
  if (!lodging) {
    return {
      id: 'contact-book-direct',
      category,
      label,
      status: 'unknown',
      evidence: `Nothing on the checked pages shows this business offers accommodation, so the book-direct check does not apply. ${evidence}`,
      fix: 'If this website does offer accommodation, say so clearly (for example "resort", "hotel" or "villas" in the page title) and add a direct booking button or form so guests can book with you on the site.',
      businessImpact:
        'The book-direct check only applies to businesses offering accommodation; it is left unknown rather than guessed.',
      weight,
    };
  }

  if (hasDirect) {
    const otaNote = hasOtaBooking
      ? ' Guests can also book on third-party sites; keeping a clearly visible direct option gives them the choice.'
      : '';
    return {
      id: 'contact-book-direct',
      category,
      label,
      status: 'pass',
      evidence: `${evidence}.${otaNote}`,
      fix: 'Keep the direct booking button or form easy to find on every page, and check that it works well on mobile.',
      businessImpact:
        'When guests finish the booking on your own website or your own booking engine, you keep the guest relationship: their contact details, dates and requests stay with you.',
      weight,
    };
  }

  if (hasOtaBooking) {
    return {
      id: 'contact-book-direct',
      category,
      label,
      status: 'fail',
      evidence: `${evidence}. No way to book on the website itself was found.`,
      fix: 'Give guests a way to book on your own website — a booking page, a short form asking for dates and number of guests, or your booking engine (for example Cloudbeds, Little Hotelier, SiteMinder or Beds24) — and make that button at least as visible as the third-party site buttons.',
      businessImpact:
        'When every booking is completed on a third-party platform, the platform holds the guest contact details and the communication, and the website visitor becomes the platform’s repeat guest instead of yours.',
      weight,
    };
  }

  if (hasEnquiry && !hasOtherBooking) {
    return {
      id: 'contact-book-direct',
      category,
      label,
      status: 'warn',
      evidence: `${evidence}. No on-site booking page, booking form, or booking engine was found, so guests can only enquire and wait for a reply.`,
      fix: 'Add a way to book on your own website: a booking page, a short form that asks for dates and number of guests, or your booking engine (for example Cloudbeds, Little Hotelier, SiteMinder or Beds24). Put it next to your chat and phone details.',
      businessImpact:
        'Enquiry-only booking means guests must wait for a reply before their stay is confirmed; many book elsewhere instead of waiting.',
      weight,
    };
  }

  return {
    id: 'contact-book-direct',
    category,
    label,
    status: 'unknown',
    evidence: `${evidence}. Could not confirm how guests book, so this check needs a person to review it.`,
    fix: 'Check how guests book today. If bookings happen on your own site, make the booking button obvious; if they happen elsewhere, add a direct booking option on the website.',
    businessImpact:
      'Without a confirmed booking path, visitors cannot tell how to reserve a stay and may give up.',
    weight,
  };
}

/**
 * Replace (or append) the computed book-direct finding in the findings array.
 * Called with homepage-only facts while building findings, then again with the
 * sampled-page facts once verification has completed.
 */
export function upsertBookDirectFinding(
  findings: AuditFinding[],
  pages: { homepage: BookDirectPageInput; sampled: BookDirectPageInput[] }
): void {
  const finding = buildBookDirectFinding(pages);
  const idx = findings.findIndex((f) => f.id === 'contact-book-direct');
  if (idx === -1) {
    findings.push(finding);
  } else {
    findings[idx] = finding;
  }
}
