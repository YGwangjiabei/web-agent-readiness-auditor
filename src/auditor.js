/**
 * Core audit engine for web-agent-readiness-auditor.
 *
 * The engine uses only Node.js 22+ built-ins (global fetch, node:dns,
 * node:net, and TextDecoder). It performs public, read-only GET requests against
 * a homepage and that origin's standard metadata endpoints. No browser, login,
 * CAPTCHA bypass, or third-party package is used.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const ENGINE_VERSION = '1.0.0';

export const LIMITS = Object.freeze({
  maxUrls: 500,
  defaultMaxConcurrency: 5,
  minConcurrency: 1,
  maxConcurrency: 20,
  defaultTimeoutMs: 10000,
  minTimeoutMs: 250,
  maxTimeoutMs: 60000,
  maxUrlLength: 2048,
  maxRedirects: 5,
  homepageMaxBytes: 2_000_000,
  metadataMaxBytes: 512_000,
  sitemapMaxBytes: 1_048_576,
});

export const AI_BOTS = Object.freeze([
  { id: 'gptbot', userAgent: 'GPTBot', label: 'OpenAI training crawler', weight: 6, core: true },
  { id: 'claudebot', userAgent: 'ClaudeBot', label: 'Anthropic crawler', weight: 6, core: true },
  { id: 'perplexitybot', userAgent: 'PerplexityBot', label: 'Perplexity search crawler', weight: 6, core: true },
  { id: 'oai-searchbot', userAgent: 'OAI-SearchBot', label: 'OpenAI search crawler', weight: 4, core: false },
  { id: 'google-extended', userAgent: 'Google-Extended', label: 'Google AI training control', weight: 1, core: false },
  { id: 'ccbot', userAgent: 'CCBot', label: 'Common Crawl crawler', weight: 1, core: false },
]);

const CATEGORY_DEFINITIONS = Object.freeze([
  { id: 'ai_discovery', label: 'AI discovery files', maxScore: 24 },
  { id: 'ai_crawler_access', label: 'AI crawler access', maxScore: 28, optional: true },
  { id: 'structured_data', label: 'Structured data (JSON-LD)', maxScore: 12 },
  { id: 'open_graph', label: 'Open Graph metadata', maxScore: 8 },
  { id: 'core_meta', label: 'Core SEO metadata', maxScore: 8 },
  { id: 'headings', label: 'Heading hierarchy', maxScore: 6 },
  { id: 'semantic_html', label: 'Semantic HTML', maxScore: 6 },
  { id: 'content_signal', label: 'Content depth & text-to-HTML ratio', maxScore: 8 },
]);

export const SCORE_WEIGHTS = Object.freeze({
  llmsTxt: 12,
  llmsFullTxt: 4,
  agentManifest: 4,
  sitemapXml: 4,
  robotsTxt: 4,
  aiBots: Object.freeze(Object.fromEntries(AI_BOTS.map((bot) => [bot.id, bot.weight]))),
  jsonLdSchemaContext: 6,
  jsonLdRecognizedTypes: 6,
  ogTitle: 2,
  ogDescription: 2,
  ogImage: 2,
  ogUrl: 1,
  ogType: 1,
  metaTitle: 2,
  metaDescription: 2,
  metaCanonical: 1,
  metaViewport: 1,
  htmlLang: 1,
  metaRobotsIndexable: 1,
  headingSingleH1: 3,
  headingH2: 2,
  headingNoSkippedLevels: 1,
  semanticMain: 2,
  semanticArticle: 1,
  semanticHeader: 1,
  semanticNav: 1,
  semanticFooter: 1,
  contentWords: 4,
  textToHtmlRatio: 4,
});

const USER_AGENT = 'WebAgentReadinessAuditor/1.0 (+https://apify.com/web-agent-readiness-auditor; public read-only audit)';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SEVERITY_RANK = Object.freeze({ low: 1, medium: 2, high: 3, critical: 4 });
const DEFAULT_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5';
const TEXT_ACCEPT = 'text/plain,text/markdown,text/x-markdown,application/json,application/xml,text/xml,*/*;q=0.5';

const LOCAL_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const LOCAL_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.intranet',
  '.corp',
  '.localdomain',
];

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  laquo: '\u00ab',
  raquo: '\u00bb',
  bull: '\u2022',
  middot: '\u00b7',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
  sect: '\u00a7',
  para: '\u00b6',
  deg: '\u00b0',
  times: '\u00d7',
  divide: '\u00f7',
  plusmn: '\u00b1',
  frac12: '\u00bd',
  frac14: '\u00bc',
  frac34: '\u00be',
  sup2: '\u00b2',
  sup3: '\u00b3',
  micro: '\u00b5',
});

const RECOGNIZED_SCHEMA_TYPES = new Set([
  'organization',
  'website',
  'webpage',
  'article',
  'newsarticle',
  'blogposting',
  'product',
  'faqpage',
  'howto',
  'breadcrumblist',
  'localbusiness',
  'softwareapplication',
  'event',
  'recipe',
  'review',
  'person',
  'videoobject',
  'course',
  'jobposting',
  'book',
  'service',
  'offer',
  'itemlist',
  'collectionpage',
  'profilepage',
  'searchaction',
  'mobileapplication',
  'webapplication',
  'qapage',
  'dataset',
]);

/** Error raised for invalid or unsafe URLs. */
export class SafeUrlError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SafeUrlError';
    this.code = code;
  }
}

/** Error raised for invalid Actor/CLI input (not for per-URL failures). */
export class AuditInputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuditInputError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// URL validation and SSRF guard
// ---------------------------------------------------------------------------

function isPrivateIPv4(address) {
  const parts = address.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c] = parts;

  if (a === 0 || a === 10 || a === 127 || a >= 224) return true; // this network, private, loopback, multicast/reserved
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local, including cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  return false;
}

function parseIPv6ToHextets(address) {
  let input = address.toLowerCase();
  const zoneIndex = input.indexOf('%');
  if (zoneIndex !== -1) input = input.slice(0, zoneIndex);
  if (!input.includes(':')) return null;

  const doubleColonParts = input.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const tokens = side.split(':');
    const result = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = token.split('.').map((part) => Number(part));
        if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
          return null;
        }
        result.push(((octets[0] << 8) | octets[1]) & 0xffff, ((octets[2] << 8) | octets[3]) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        result.push(Number.parseInt(token, 16));
      }
    }
    return result;
  };

  const left = parseSide(doubleColonParts[0]);
  const right = doubleColonParts.length === 2 ? parseSide(doubleColonParts[1]) : [];
  if (!left || !right) return null;

  if (doubleColonParts.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return [...left, ...new Array(missing).fill(0), ...right];
  }
  return left.length === 8 ? left : null;
}

function isPrivateIPv6(address) {
  const hextets = parseIPv6ToHextets(address);
  if (!hextets) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  const embeddedIPv4 = (high, low) => `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;

  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true; // ::/96: unspecified, loopback, and deprecated IPv4-compatible addresses
  }
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPrivateIPv4(embeddedIPv4(h6, h7)); // IPv4-mapped ::ffff:0:0/96
  }
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return true; // IPv4-translated ::ffff:0:0:0/96
  }
  if ((h0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((h0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((h0 & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
  if ((h0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (h0 === 0x2001 && h1 === 0x0db8) return true; // documentation 2001:db8::/32
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true; // discard-only 100::/64
  if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0) return true; // benchmarking 2001:2::/48
  if (h0 === 0x2001 && h1 === 0x0000) return true; // Teredo 2001::/32
  if (h0 === 0x2002) return true; // 6to4 2002::/16
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return isPrivateIPv4(embeddedIPv4(h6, h7)); // well-known NAT64 64:ff9b::/96
    }
    if (h2 === 0x0001) return true; // local-use NAT64 64:ff9b:1::/48
  }
  return false;
}

/**
 * Returns true for private, loopback, link-local, multicast, documentation,
 * carrier-grade NAT, and other non-public IPv4/IPv6 addresses.
 * Unparseable input is treated as unsafe.
 */
export function isPrivateIp(address) {
  if (typeof address !== 'string') return true;
  let value = address.trim().toLowerCase();
  if (!value) return true;
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  const zoneIndex = value.indexOf('%');
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);

  const version = isIP(value);
  if (version === 4) return isPrivateIPv4(value);
  if (version === 6) return isPrivateIPv6(value);
  return true;
}

function stripIpv6Brackets(hostname) {
  const value = String(hostname || '').toLowerCase();
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

function normalizeHostname(hostname) {
  return stripIpv6Brackets(hostname).replace(/\.+$/, '');
}

/** True for localhost, cloud metadata hostnames, and common internal-only suffixes. */
export function isLocalHostname(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (LOCAL_HOSTNAMES.has(host)) return true;
  return LOCAL_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Synchronously validate and normalize a URL without doing DNS I/O.
 * Rejects non-HTTP(S) schemes, embedded credentials, localhost/internal names,
 * single-label hosts, and private/reserved IPv4/IPv6 literals.
 *
 * `allowPrivateNetworks` exists only for local mock-server tests and must never
 * be wired to Actor input.
 */
export function parseSafeUrl(rawUrl, { allowPrivateNetworks = false } = {}) {
  if (typeof rawUrl !== 'string') {
    throw new SafeUrlError('INVALID_URL', 'URL must be a string.');
  }
  const input = rawUrl.trim();
  if (!input) throw new SafeUrlError('INVALID_URL', 'URL must not be empty.');
  if (input.length > LIMITS.maxUrlLength) {
    throw new SafeUrlError('INVALID_URL', `URL is longer than ${LIMITS.maxUrlLength} characters.`);
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    throw new SafeUrlError('INVALID_URL', `"${input}" is not a valid absolute URL.`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeUrlError('UNSUPPORTED_PROTOCOL', `Only http:// and https:// URLs are supported (received "${url.protocol}").`);
  }
  if (url.username || url.password) {
    throw new SafeUrlError('CREDENTIALS_NOT_ALLOWED', 'URLs containing usernames or passwords are not allowed.');
  }
  if (!url.hostname) {
    throw new SafeUrlError('INVALID_URL', 'URL must include a hostname.');
  }

  url.hash = '';

  const hostForIp = normalizeHostname(url.hostname);
  const ipVersion = isIP(hostForIp);
  if (ipVersion !== 0) {
    if (!allowPrivateNetworks && isPrivateIp(hostForIp)) {
      throw new SafeUrlError(
        'BLOCKED_PRIVATE_ADDRESS',
        `Target address ${hostForIp} is private, loopback, link-local, or reserved and cannot be audited.`,
      );
    }
  } else if (!allowPrivateNetworks) {
    if (!hostForIp) {
      throw new SafeUrlError('INVALID_URL', 'URL must include a hostname.');
    }
    if (isLocalHostname(hostForIp)) {
      throw new SafeUrlError('BLOCKED_HOSTNAME', `Hostname "${hostForIp}" is local or internal and cannot be audited.`);
    }
    if (!hostForIp.includes('.')) {
      throw new SafeUrlError('BLOCKED_HOSTNAME', `Hostname "${hostForIp}" is not a public fully qualified domain name.`);
    }
  }

  return url;
}

function createAbortError() {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Validate a URL and resolve its hostname, rejecting any non-public resolved
 * address. IP literals skip DNS. Returns the normalized URL object.
 */
export async function resolveSafeUrl(rawUrl, { allowPrivateNetworks = false, signal } = {}) {
  const source = rawUrl instanceof URL ? rawUrl.href : rawUrl;
  const url = parseSafeUrl(source, { allowPrivateNetworks });
  const host = normalizeHostname(url.hostname);

  if (allowPrivateNetworks || isIP(host) !== 0) return url;

  let addresses;
  try {
    addresses = await raceWithAbort(lookup(host, { all: true, verbatim: true }), signal);
  } catch (error) {
    if (signal?.aborted) throw createAbortError();
    if (error instanceof SafeUrlError) throw error;
    throw new SafeUrlError('DNS_ERROR', `Could not resolve hostname "${host}".`);
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new SafeUrlError('DNS_ERROR', `Hostname "${host}" did not resolve to any address.`);
  }
  for (const entry of addresses) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (!address || isPrivateIp(address)) {
      throw new SafeUrlError(
        'BLOCKED_PRIVATE_ADDRESS',
        `Hostname "${host}" resolves to a private or reserved address (${address || 'unknown'}), so the request was blocked.`,
      );
    }
  }
  return url;
}

// ---------------------------------------------------------------------------
// Safe HTTP fetching
// ---------------------------------------------------------------------------

async function readBodyLimited(response, maxBytes) {
  if (!response.body) return { text: '', bytesRead: 0, truncated: false };

  const reader = response.body.getReader();
  const chunks = [];
  let bytesRead = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - bytesRead;
      if (remaining <= 0) {
        truncated = true;
        try {
          await reader.cancel();
        } catch {
          // The stream may already be closed by the peer.
        }
        break;
      }

      if (value.byteLength > remaining) {
        chunks.push(Buffer.from(value.buffer, value.byteOffset, remaining));
        bytesRead += remaining;
        truncated = true;
        try {
          await reader.cancel();
        } catch {
          // The stream may already be closed by the peer.
        }
        break;
      }

      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      bytesRead += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore locks that were already released.
    }
  }

  const merged = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  const text = new TextDecoder('utf-8').decode(merged);
  return { text, bytesRead, truncated };
}

function classifyFetchError(error, timedOut, timeoutMs) {
  if (timedOut) {
    return { code: 'TIMEOUT', message: `Request timed out after ${timeoutMs} ms.` };
  }
  if (error instanceof SafeUrlError) {
    return { code: error.code, message: error.message };
  }
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    return { code: 'TIMEOUT', message: `Request timed out after ${timeoutMs} ms.` };
  }

  const code = String(error?.cause?.code || error?.code || '');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return { code: 'DNS_ERROR', message: 'Could not resolve the target hostname.' };
  }
  if (
    code.startsWith('ERR_TLS') ||
    code.startsWith('CERT_') ||
    code.includes('SELF_SIGNED') ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
  ) {
    return { code: 'TLS_ERROR', message: `TLS handshake or certificate validation failed (${code}).` };
  }
  return {
    code: 'NETWORK_ERROR',
    message: code ? `Network request failed (${code}).` : 'Network request failed before an HTTP response was received.',
  };
}

/**
 * Fetch one URL with a hard per-request timeout, bounded body size, manual
 * redirect handling, and SSRF validation on every redirect hop.
 */
async function fetchResource(rawUrl, options = {}) {
  const {
    timeoutMs = LIMITS.defaultTimeoutMs,
    maxBytes = LIMITS.metadataMaxBytes,
    headers = {},
    allowPrivateNetworks = false,
    maxRedirects = LIMITS.maxRedirects,
  } = options;

  const startedAt = performance.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const requestHeaders = {
    'user-agent': USER_AGENT,
    accept: DEFAULT_ACCEPT,
    'accept-language': 'en;q=0.9,*;q=0.5',
    ...headers,
  };

  let currentUrl = rawUrl;
  const redirects = [];

  const baseResult = {
    reachable: false,
    url: rawUrl,
    finalUrl: null,
    status: null,
    contentType: '',
    body: '',
    bytes: 0,
    truncated: false,
    redirects,
    elapsedMs: 0,
    error: null,
  };

  try {
    while (true) {
      const safeUrl = await resolveSafeUrl(currentUrl, { allowPrivateNetworks, signal: controller.signal });
      const response = await fetch(safeUrl.href, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: requestHeaders,
      });

      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        try {
          await response.body?.cancel();
        } catch {
          // Redirect bodies are intentionally discarded.
        }
        if (redirects.length >= maxRedirects) {
          throw new SafeUrlError('TOO_MANY_REDIRECTS', `Exceeded the limit of ${maxRedirects} redirects.`);
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, safeUrl).href;
        } catch {
          throw new SafeUrlError('INVALID_REDIRECT', 'Server returned an invalid redirect Location header.');
        }
        redirects.push({ from: safeUrl.href, to: nextUrl, status: response.status });
        currentUrl = nextUrl;
        continue;
      }

      const { text, bytesRead, truncated } = await readBodyLimited(response, maxBytes);
      return {
        ...baseResult,
        reachable: true,
        finalUrl: safeUrl.href,
        status: response.status,
        contentType: response.headers.get('content-type') || '',
        body: text,
        bytes: bytesRead,
        truncated,
        redirects,
        elapsedMs: Math.round(performance.now() - startedAt),
      };
    }
  } catch (error) {
    return {
      ...baseResult,
      finalUrl: null,
      redirects,
      elapsedMs: Math.round(performance.now() - startedAt),
      error: classifyFetchError(error, timedOut, timeoutMs),
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// robots.txt parser and matcher
// ---------------------------------------------------------------------------

/**
 * Parse robots.txt into user-agent groups, allow/disallow rules, and Sitemap
 * directives. Handles comments, BOM, CRLF, empty Disallow, and grouped agents.
 */
export function parseRobotsTxt(text) {
  const groups = [];
  const sitemaps = [];
  if (typeof text !== 'string') return { groups, sitemaps };

  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let current = null;
  let groupHasRules = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;

    const field = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();

    if (field === 'user-agent') {
      const agent = value.toLowerCase();
      if (!agent) continue;
      if (!current || groupHasRules) {
        current = { agents: [], rules: [] };
        groups.push(current);
        groupHasRules = false;
      }
      current.agents.push(agent);
    } else if (field === 'allow' || field === 'disallow') {
      if (!current) continue;
      groupHasRules = true;
      if (!value) continue; // Empty Disallow means allow everything; empty Allow is ignored.
      current.rules.push({ type: field, pattern: value });
    } else if (field === 'sitemap') {
      if (value) sitemaps.push(value);
      // A global Sitemap record between user-agent lines should not merge groups.
      if (current && current.agents.length > 0) groupHasRules = true;
    }
  }

  return { groups, sitemaps: [...new Set(sitemaps)] };
}

function compileRobotsPattern(pattern) {
  let normalized = String(pattern);
  if (!normalized.startsWith('/') && !normalized.startsWith('*')) {
    normalized = `/${normalized}`;
  }

  let anchored = false;
  if (normalized.endsWith('$')) {
    anchored = true;
    normalized = normalized.slice(0, -1);
  }

  const parts = normalized.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('.*')}${anchored ? '$' : ''}`);
}

function normalizeRobotsPath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath) return '/';
  return targetPath.startsWith('/') ? targetPath : `/${targetPath}`;
}

/**
 * Evaluate one crawler product token against a robots.txt group set.
 * Specific agent groups override User-agent: *. Within matching groups, the
 * longest matching rule wins; Allow wins ties.
 */
export function evaluateRobotsForBot(parsedOrText, userAgent, targetPath = '/') {
  const parsed = typeof parsedOrText === 'string' ? parseRobotsTxt(parsedOrText) : parsedOrText;
  const token = String(userAgent || '').trim().toLowerCase();
  const groups = Array.isArray(parsed?.groups) ? parsed.groups : [];
  const path = normalizeRobotsPath(targetPath);

  const specificGroups = groups.filter((group) => group.agents.some((agent) => agent !== '*' && agent === token));
  const wildcardGroups = groups.filter((group) => group.agents.includes('*'));

  let selectedGroups = [];
  let source = 'default';
  if (specificGroups.length > 0) {
    selectedGroups = specificGroups;
    source = 'specific';
  } else if (wildcardGroups.length > 0) {
    selectedGroups = wildcardGroups;
    source = 'wildcard';
  }

  if (selectedGroups.length === 0) {
    return { userAgent: userAgent || '', allowed: true, matchedRule: null, ruleType: null, matchedPattern: null, source };
  }

  let best = null;
  for (const group of selectedGroups) {
    for (const rule of group.rules) {
      let regex;
      try {
        regex = compileRobotsPattern(rule.pattern);
      } catch {
        continue;
      }
      if (!regex.test(path)) continue;

      const isAllow = rule.type === 'allow';
      const specificity = rule.pattern.length;
      if (
        !best ||
        specificity > best.specificity ||
        (specificity === best.specificity && isAllow && !best.isAllow)
      ) {
        best = { isAllow, pattern: rule.pattern, specificity };
      }
    }
  }

  if (!best) {
    return { userAgent: userAgent || '', allowed: true, matchedRule: null, ruleType: null, matchedPattern: null, source };
  }
  return {
    userAgent: userAgent || '',
    allowed: best.isAllow,
    matchedRule: `${best.isAllow ? 'Allow' : 'Disallow'}: ${best.pattern}`,
    ruleType: best.isAllow ? 'allow' : 'disallow',
    matchedPattern: best.pattern,
    source,
  };
}

// ---------------------------------------------------------------------------
// HTML analysis helpers
// ---------------------------------------------------------------------------

function collapseWhitespace(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const codePoint = Number.parseInt(lower.slice(2), 16);
      return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    if (lower.startsWith('#')) {
      const codePoint = Number.parseInt(lower.slice(1), 10);
      return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
  });
}

function parseTagAttributes(tagText) {
  const attrs = Object.create(null);
  const source = String(tagText)
    .replace(/^<\s*\/?\s*[^\s/>]+/, '')
    .replace(/\/?>\s*$/, '');

  const attrRegex = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(source)) !== null) {
    const name = match[1].toLowerCase();
    if (!name) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!(name in attrs)) attrs[name] = decodeHtmlEntities(value);
  }
  return attrs;
}

function hasSchemaOrgContext(value) {
  if (Array.isArray(value)) return value.some((item) => hasSchemaOrgContext(item));
  if (!value || typeof value !== 'object') return false;
  const context = value['@context'];
  if (!context) return false;
  try {
    return JSON.stringify(context).toLowerCase().includes('schema.org');
  } catch {
    return typeof context === 'string' && context.toLowerCase().includes('schema.org');
  }
}

function collectJsonLdTypes(value, types, budget) {
  if (!value || typeof value !== 'object' || budget.remaining <= 0) return;
  budget.remaining -= 1;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdTypes(item, types, budget);
    return;
  }

  const rawType = value['@type'];
  if (typeof rawType === 'string') {
    if (rawType.trim()) types.add(rawType.trim());
  } else if (Array.isArray(rawType)) {
    for (const entry of rawType) {
      if (typeof entry === 'string' && entry.trim()) types.add(entry.trim());
    }
  }

  for (const key of Object.keys(value)) {
    if (key === '@context' || key === '@type') continue;
    const child = value[key];
    if (child && typeof child === 'object') collectJsonLdTypes(child, types, budget);
  }
}

function analyzeJsonLd(html) {
  const blocks = [];
  let invalidBlocks = 0;
  let schemaOrgBlocks = 0;
  const types = new Set();

  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(`<script ${match[1]}>`);
    const type = String(attrs.type || '').toLowerCase().split(';')[0].trim();
    if (type !== 'application/ld+json') continue;

    let text = match[2].trim();
    if (text.startsWith('<!--')) text = text.slice(4);
    if (text.endsWith('-->')) text = text.slice(0, -3);
    text = text.trim();
    if (text.startsWith('<![CDATA[') && text.endsWith(']]>')) text = text.slice(9, -3).trim();

    try {
      const parsed = JSON.parse(text);
      const budget = { remaining: 20000 };
      blocks.push(parsed);
      if (hasSchemaOrgContext(parsed)) schemaOrgBlocks += 1;
      collectJsonLdTypes(parsed, types, budget);
    } catch {
      invalidBlocks += 1;
    }
  }

  const allTypes = [...types];
  return {
    blocks: blocks.length + invalidBlocks,
    validBlocks: blocks.length,
    schemaOrgBlocks,
    invalidBlocks,
    types: allTypes,
    recognizedTypes: allTypes.filter((type) => RECOGNIZED_SCHEMA_TYPES.has(type.toLowerCase())),
  };
}

function analyzeHeadings(html) {
  const headingRegex = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
  const sequence = [];
  const h1s = [];
  const skippedLevels = [];
  let h2Count = 0;
  let previousLevel = 1;
  let match;

  while ((match = headingRegex.exec(html)) !== null && sequence.length < 500) {
    const level = Number(match[1]);
    const text = collapseWhitespace(decodeHtmlEntities(match[2].replace(/<[^>]*>/g, ' ')));
    sequence.push(level);
    if (level === 1) h1s.push(text.slice(0, 200));
    if (level === 2) h2Count += 1;
    if (level > previousLevel + 1) skippedLevels.push(`h${previousLevel}->h${level}`);
    previousLevel = level;
  }

  return {
    count: sequence.length,
    h1Count: h1s.length,
    h2Count,
    h1s,
    sequence,
    skippedLevels,
  };
}

function extractVisibleText(html) {
  const withoutNonContent = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  const withoutTags = withoutNonContent.replace(/<[^>]*>/g, ' ');
  return collapseWhitespace(decodeHtmlEntities(withoutTags));
}

/** Word count that treats Latin/Cyrillic/etc. tokens as words and each CJK character as one word. */
export function countWords(text) {
  if (!text) return 0;
  const cjkPattern = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
  const cjkMatches = String(text).match(cjkPattern);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const withoutCjk = String(text).replace(cjkPattern, ' ');
  const tokens = withoutCjk.match(/[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*/gu);
  return cjkCount + (tokens ? tokens.length : 0);
}

function escapeHtmlAttribute(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function analyzeHtml(rawHtml, finalUrl) {
  const html = typeof rawHtml === 'string' ? rawHtml : '';

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const title = titleMatch ? collapseWhitespace(decodeHtmlEntities(titleMatch[1])) : '';

  const metaByName = new Map();
  const metaRegex = /<meta\b[^>]*>/gi;
  let metaMatch;
  while ((metaMatch = metaRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(metaMatch[0]);
    const key = String(attrs.name || attrs.property || '').trim().toLowerCase();
    const content = collapseWhitespace(attrs.content || '');
    if (key && content && !metaByName.has(key)) metaByName.set(key, content);
  }

  let canonical = '';
  const linkRegex = /<link\b[^>]*>/gi;
  let linkMatch;
  while ((linkMatch = linkRegex.exec(html)) !== null) {
    const attrs = parseTagAttributes(linkMatch[0]);
    const relTokens = String(attrs.rel || '').toLowerCase().split(/\s+/).filter(Boolean);
    const href = String(attrs.href || '').trim();
    if (relTokens.includes('canonical') && href) {
      canonical = href;
      break;
    }
  }
  if (canonical) {
    try {
      canonical = new URL(canonical, finalUrl).href;
    } catch {
      // Keep the raw href when it cannot be resolved.
    }
  }

  let lang = '';
  const htmlTagMatch = html.match(/<html\b[^>]*>/i);
  if (htmlTagMatch) {
    lang = collapseWhitespace(parseTagAttributes(htmlTagMatch[0]).lang || '');
  }

  const metaDescription = metaByName.get('description') || '';
  const viewport = metaByName.get('viewport') || '';
  const robotsMeta = metaByName.get('robots') ?? metaByName.get('googlebot') ?? '';
  const robotsTokens = robotsMeta.toLowerCase().split(/[\s,]+/).filter(Boolean);
  const indexable = !robotsTokens.includes('noindex') && !robotsTokens.includes('none');

  const og = {
    title: metaByName.get('og:title') || '',
    description: metaByName.get('og:description') || '',
    image: metaByName.get('og:image') || '',
    url: metaByName.get('og:url') || '',
    type: metaByName.get('og:type') || '',
  };

  const jsonLd = analyzeJsonLd(html);
  const headings = analyzeHeadings(html);
  const semantic = {
    main: (html.match(/<main\b/gi) || []).length,
    article: (html.match(/<article\b/gi) || []).length,
    header: (html.match(/<header\b/gi) || []).length,
    nav: (html.match(/<nav\b/gi) || []).length,
    footer: (html.match(/<footer\b/gi) || []).length,
    section: (html.match(/<section\b/gi) || []).length,
  };

  const visibleText = extractVisibleText(html);
  const wordCount = countWords(visibleText);
  const textLength = visibleText.length;
  const htmlLength = html.length;
  const ratio = htmlLength > 0 ? textLength / htmlLength : 0;

  return {
    htmlLength,
    title,
    titleLength: title.length,
    metaDescription,
    metaDescriptionLength: metaDescription.length,
    canonical: canonical || null,
    lang: lang || null,
    viewport: viewport || null,
    robotsMeta: robotsMeta || null,
    indexable,
    og,
    jsonLd,
    headings,
    semantic,
    content: {
      wordCount,
      textLength,
      htmlLength,
      textToHtmlRatio: Number(ratio.toFixed(4)),
    },
  };
}

// ---------------------------------------------------------------------------
// Metadata file interpretation
// ---------------------------------------------------------------------------

function looksLikeHtml(body, contentType = '') {
  if (/text\/html|application\/xhtml\+xml/i.test(String(contentType || ''))) return true;
  return /^\s*(?:<!doctype\s+html|<html\b)/i.test(String(body || '').slice(0, 512));
}

function isSuccessfulResponse(resource) {
  return Boolean(resource && resource.reachable && resource.status >= 200 && resource.status < 300);
}

function inspectTextFile(resource, { withSummary = false } = {}) {
  const info = {
    found: false,
    url: resource.finalUrl || resource.url,
    state: 'missing',
    httpStatus: resource.status,
    contentType: resource.contentType || null,
    bytes: resource.bytes || 0,
    errorCode: resource.error?.code ?? null,
    title: null,
    hasH1: false,
    linkCount: 0,
  };
  if (withSummary) info.hasSummary = false;

  if (!resource.reachable) {
    info.state = resource.error?.code === 'TIMEOUT' ? 'timeout' : 'network_error';
    return info;
  }
  if (!isSuccessfulResponse(resource)) {
    info.state = resource.status === 404 || resource.status === 410 ? 'missing' : 'http_error';
    return info;
  }
  if (looksLikeHtml(resource.body, resource.contentType) && !looksLikeMarkdown(resource.body)) {
    info.state = 'html_response';
    return info;
  }

  const body = String(resource.body || '').replace(/^\uFEFF/, '').trim();
  if (!body) {
    info.state = 'empty';
    return info;
  }

  const headingMatch = body.match(/^#\s+(.+?)\s*$/m);
  info.title = headingMatch ? collapseWhitespace(headingMatch[1]).slice(0, 200) : null;
  info.hasH1 = Boolean(info.title);
  info.linkCount = (body.match(/\[[^\]\r\n]+\]\([^)\r\n]+\)/g) || []).length;
  if (withSummary) info.hasSummary = /^>\s+\S/m.test(body);
  info.found = true;
  info.state = 'valid';
  return info;
}

function looksLikeMarkdown(body) {
  return /^\s*#\s+\S/m.test(String(body || '').slice(0, 4096));
}

function inspectManifestCandidate(resource, path) {
  const info = {
    path,
    found: false,
    validJson: false,
    state: 'missing',
    url: resource.finalUrl || resource.url,
    httpStatus: resource.status,
    contentType: resource.contentType || null,
    bytes: resource.bytes || 0,
    errorCode: resource.error?.code ?? null,
    keys: [],
  };

  if (!resource.reachable) {
    info.state = resource.error?.code === 'TIMEOUT' ? 'timeout' : 'network_error';
    return info;
  }
  if (!isSuccessfulResponse(resource)) {
    info.state = resource.status === 404 || resource.status === 410 ? 'missing' : 'http_error';
    return info;
  }
  if (looksLikeHtml(resource.body, resource.contentType)) {
    info.state = 'html_response';
    return info;
  }

  const body = String(resource.body || '').replace(/^\uFEFF/, '').trim();
  if (!body) {
    info.state = 'empty';
    return info;
  }

  let parsed;
  try {
    parsed = JSON.parse(body);
    info.validJson = true;
  } catch {
    info.state = 'invalid_json';
    return info;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    info.state = 'invalid_structure';
    return info;
  }
  if (Object.keys(parsed).length === 0) {
    info.state = 'empty_object';
    return info;
  }

  info.found = true;
  info.state = 'valid';
  info.keys = Object.keys(parsed).slice(0, 25);
  return info;
}

/**
 * Inspect both well-known agent manifest locations. The well-known path is
 * preferred when both are valid.
 */
function inspectAgentManifest(wellKnownResource, legacyResource) {
  const candidates = [
    inspectManifestCandidate(wellKnownResource, '/.well-known/agent.json'),
    inspectManifestCandidate(legacyResource, '/agent-manifest.json'),
  ];
  const chosen = candidates.find((candidate) => candidate.found) || null;
  const primary = chosen || candidates.find((candidate) => candidate.state !== 'missing') || candidates[0];

  return {
    found: Boolean(chosen),
    url: primary.url,
    source: chosen ? (chosen === candidates[0] ? 'well-known' : 'agent-manifest') : null,
    state: chosen ? 'valid' : primary.state,
    httpStatus: primary.httpStatus,
    contentType: primary.contentType,
    bytes: primary.bytes,
    errorCode: primary.errorCode,
    keys: chosen ? chosen.keys : [],
    candidates: candidates.map((candidate) => ({
      path: candidate.path,
      found: candidate.found,
      validJson: candidate.validJson,
      state: candidate.state,
      httpStatus: candidate.httpStatus,
      contentType: candidate.contentType,
      bytes: candidate.bytes,
      errorCode: candidate.errorCode,
    })),
  };
}

function inspectSitemap(resource) {
  const info = {
    found: false,
    url: resource.finalUrl || resource.url,
    state: 'missing',
    httpStatus: resource.status,
    contentType: resource.contentType || null,
    bytes: resource.bytes || 0,
    errorCode: resource.error?.code ?? null,
    kind: null,
    urlCount: 0,
  };

  if (!resource.reachable) {
    info.state = resource.error?.code === 'TIMEOUT' ? 'timeout' : 'network_error';
    return info;
  }
  if (!isSuccessfulResponse(resource)) {
    info.state = resource.status === 404 || resource.status === 410 ? 'missing' : 'http_error';
    return info;
  }
  if (looksLikeHtml(resource.body, resource.contentType)) {
    info.state = 'html_response';
    return info;
  }

  const body = String(resource.body || '').replace(/^\uFEFF/, '').trim();
  if (!body) {
    info.state = 'empty';
    return info;
  }

  const hasUrlset = /<urlset\b/i.test(body);
  const hasSitemapIndex = /<sitemapindex\b/i.test(body);
  const locCount = (body.match(/<loc>\s*[^<\s][^<]*?<\/loc>/gi) || []).length;
  if ((!hasUrlset && !hasSitemapIndex) || locCount === 0) {
    info.state = 'invalid_xml';
    return info;
  }

  info.found = true;
  info.state = 'valid';
  info.kind = hasSitemapIndex ? 'sitemapindex' : 'urlset';
  info.urlCount = locCount;
  return info;
}

function publicBot(bot, allowed, source, matchedRule = null) {
  return {
    id: bot.id,
    userAgent: bot.userAgent,
    label: bot.label,
    core: bot.core,
    weight: bot.weight,
    allowed,
    source,
    matchedRule,
  };
}

function buildRobotsDetail({ resource, checkAiBots, parsedRobots, targetPath, robotsUrl }) {
  if (!checkAiBots) {
    return {
      checked: false,
      found: false,
      state: 'skipped',
      url: robotsUrl,
      httpStatus: null,
      contentType: null,
      bytes: 0,
      groupCount: 0,
      evaluatedPath: targetPath,
      sitemaps: [],
      bots: [],
      errorCode: null,
    };
  }

  const detail = {
    checked: true,
    found: false,
    state: 'unavailable',
    url: resource.finalUrl || resource.url,
    httpStatus: resource.status,
    contentType: resource.contentType || null,
    bytes: resource.bytes || 0,
    groupCount: 0,
    evaluatedPath: targetPath,
    sitemaps: [],
    bots: [],
    errorCode: resource.error?.code ?? null,
  };

  if (!resource.reachable) {
    detail.bots = AI_BOTS.map((bot) => publicBot(bot, null, 'unavailable'));
    return detail;
  }

  if (isSuccessfulResponse(resource)) {
    if (looksLikeHtml(resource.body, resource.contentType)) {
      detail.state = 'invalid';
      detail.bots = AI_BOTS.map((bot) => publicBot(bot, true, 'default'));
      return detail;
    }

    const parsed = parsedRobots || parseRobotsTxt(resource.body || '');
    detail.found = true;
    detail.state = 'found';
    detail.groupCount = parsed.groups.length;
    detail.sitemaps = parsed.sitemaps.slice();
    detail.bots = AI_BOTS.map((bot) => {
      const evaluation = evaluateRobotsForBot(parsed, bot.userAgent, targetPath);
      return publicBot(bot, evaluation.allowed, evaluation.source, evaluation.matchedRule);
    });
    return detail;
  }

  if (resource.status >= 400 && resource.status < 500 && resource.status !== 408 && resource.status !== 429) {
    detail.state = 'absent';
    detail.bots = AI_BOTS.map((bot) => publicBot(bot, true, 'default'));
    return detail;
  }

  detail.bots = AI_BOTS.map((bot) => publicBot(bot, null, 'unavailable'));
  return detail;
}

// ---------------------------------------------------------------------------
// Input normalization
// ---------------------------------------------------------------------------

function parseBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(lower)) return true;
    if (['false', '0', 'no', 'off'].includes(lower)) return false;
  }
  return fallback;
}

function toBoundedInteger(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function normalizeSettings(options = {}) {
  const source = options && typeof options === 'object' ? options : {};
  return {
    maxConcurrency: toBoundedInteger(
      source.maxConcurrency,
      LIMITS.defaultMaxConcurrency,
      LIMITS.minConcurrency,
      LIMITS.maxConcurrency,
    ),
    timeoutMs: toBoundedInteger(source.timeoutMs, LIMITS.defaultTimeoutMs, LIMITS.minTimeoutMs, LIMITS.maxTimeoutMs),
    checkAiBots: parseBoolean(source.checkAiBots, true),
    includeRecommendations: parseBoolean(source.includeRecommendations, true),
    allowPrivateNetworks: parseBoolean(source.allowPrivateNetworks, false),
  };
}

/**
 * Validate and normalize Actor/CLI input. `allowPrivateNetworks` is deliberately
 * not read from input, so a caller cannot disable the SSRF guard via JSON.
 */
export function normalizeInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AuditInputError('INVALID_INPUT', 'Input must be a JSON object containing a "urls" array.');
  }

  let urls;
  if (typeof input.urls === 'string') {
    urls = input.urls.split(/\s+/).map((value) => value.trim()).filter(Boolean);
  } else if (Array.isArray(input.urls)) {
    urls = input.urls.slice();
  } else {
    throw new AuditInputError('MISSING_URLS', 'Provide "urls" as an array of 1-500 public HTTP(S) URLs.');
  }

  if (urls.length === 0) {
    throw new AuditInputError('MISSING_URLS', 'Provide at least one URL in "urls".');
  }
  if (urls.length > LIMITS.maxUrls) {
    throw new AuditInputError(
      'TOO_MANY_URLS',
      `Received ${urls.length} URLs, but a single run accepts at most ${LIMITS.maxUrls}. Split the list into batches.`,
    );
  }
  if (urls.every((url) => typeof url !== 'string' || url.trim() === '')) {
    throw new AuditInputError('MISSING_URLS', 'At least one non-empty URL string is required.');
  }

  const settings = normalizeSettings(input);
  return {
    urls,
    maxConcurrency: settings.maxConcurrency,
    timeoutMs: settings.timeoutMs,
    checkAiBots: settings.checkAiBots,
    includeRecommendations: settings.includeRecommendations,
  };
}

// ---------------------------------------------------------------------------
// Scoring and result construction
// ---------------------------------------------------------------------------

/** Convert a 0-100 score into an A-F letter grade. */
export function scoreToGrade(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function buildScoreBreakdown(checks, checkAiBots) {
  const breakdown = {};
  let rawScore = 0;
  let maxPossibleScore = 0;

  for (const definition of CATEGORY_DEFINITIONS) {
    const categoryChecks = checks.filter((check) => check.category === definition.id);
    const maxScore = categoryChecks.reduce((sum, check) => sum + check.maxPoints, 0);
    const score = categoryChecks.reduce((sum, check) => sum + check.points, 0);

    rawScore += score;
    maxPossibleScore += maxScore;

    const entry = {
      label: definition.label,
      score,
      maxScore,
      percentage: maxScore > 0 ? Math.round((score / maxScore) * 100) : null,
    };
    if (definition.id === 'ai_crawler_access' && !checkAiBots) {
      entry.percentage = null;
      entry.skipped = true;
    }
    breakdown[definition.id] = entry;
  }

  return { breakdown, rawScore, maxPossibleScore };
}

function buildZeroScoreBreakdown(checkAiBots) {
  const breakdown = {};
  for (const definition of CATEGORY_DEFINITIONS) {
    const skipped = definition.id === 'ai_crawler_access' && !checkAiBots;
    breakdown[definition.id] = {
      label: definition.label,
      score: 0,
      maxScore: skipped ? 0 : definition.maxScore,
      percentage: skipped ? null : 0,
      ...(skipped ? { skipped: true } : {}),
    };
  }
  return breakdown;
}

function createFailureResult({ rawUrl, auditedAt, settings, error, elapsedMs, status }) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : String(rawUrl ?? '');
  const code = error?.code || (status === 'timeout' ? 'TIMEOUT' : status === 'rejected' ? 'INVALID_URL' : 'AUDIT_ERROR');
  const message = error?.message || 'The URL could not be audited.';
  const maxPossibleScore = settings.checkAiBots ? 100 : 72;

  let recommendation;
  if (status === 'rejected') {
    recommendation = {
      id: 'provide-public-url',
      category: 'availability',
      severity: 'high',
      priority: 1,
      impactPoints: maxPossibleScore,
      title: 'Provide a valid public URL',
      action:
        'Use a public http:// or https:// URL without embedded credentials. Private, loopback, link-local, reserved, and single-label hosts are blocked to prevent SSRF.',
    };
  } else if (status === 'timeout') {
    recommendation = {
      id: 'verify-url-accessibility',
      category: 'availability',
      severity: 'high',
      priority: 1,
      impactPoints: maxPossibleScore,
      title: 'Make the homepage respond within the timeout',
      action: `The homepage did not respond within ${settings.timeoutMs} ms. Increase timeoutMs for slow origins or audit a faster, publicly reachable URL.`,
    };
  } else {
    recommendation = {
      id: 'verify-url-accessibility',
      category: 'availability',
      severity: 'high',
      priority: 1,
      impactPoints: maxPossibleScore,
      title: 'Make the homepage reachable',
      action: `Verify that ${url || 'the URL'} is publicly reachable and returns an HTTP response. ${message}`,
    };
  }

  return {
    url,
    finalUrl: null,
    origin: null,
    auditedAt,
    status,
    billable: false,
    httpStatus: null,
    responseTimeMs: Math.max(0, Math.round(elapsedMs || 0)),
    score: 0,
    rawScore: 0,
    maxPossibleScore,
    grade: 'F',
    scoreBreakdown: buildZeroScoreBreakdown(settings.checkAiBots),
    checks: [],
    summary: { passed: 0, partial: 0, failed: 0, skipped: 0, totalChecks: 0 },
    details: {
      homepage: null,
      html: null,
      robots: null,
      files: null,
    },
    recommendations: settings.includeRecommendations ? [recommendation] : [],
    error: { code, message },
    engineVersion: ENGINE_VERSION,
  };
}

// ---------------------------------------------------------------------------
// Single-URL audit
// ---------------------------------------------------------------------------

/**
 * Audit one URL and return a complete scorecard record. Invalid/private URLs,
 * network errors, and timeouts never throw; they return a non-billable record
 * with status "rejected", "timeout", or "error".
 */
export async function auditUrl(rawUrl, options = {}) {
  const settings = normalizeSettings(options);
  const auditedAt = new Date().toISOString();
  const displayUrl = typeof rawUrl === 'string' ? rawUrl.trim() : String(rawUrl ?? '');
  const allowPrivateNetworks = settings.allowPrivateNetworks;

  let parsedUrl;
  try {
    parsedUrl = parseSafeUrl(rawUrl, { allowPrivateNetworks });
  } catch (error) {
    return createFailureResult({ rawUrl, auditedAt, settings, error, elapsedMs: 0, status: 'rejected' });
  }

  const fetchBase = { timeoutMs: settings.timeoutMs, allowPrivateNetworks };
  const home = await fetchResource(parsedUrl.href, {
    ...fetchBase,
    maxBytes: LIMITS.homepageMaxBytes,
    headers: { accept: DEFAULT_ACCEPT },
  });

  if (!home.reachable) {
    const status = home.error?.code === 'TIMEOUT' ? 'timeout' : 'error';
    const error = home.error || { code: 'NETWORK_ERROR', message: 'Network request failed.' };
    return createFailureResult({ rawUrl, auditedAt, settings, error, elapsedMs: home.elapsedMs, status });
  }

  const finalUrlObj = new URL(home.finalUrl);
  const origin = finalUrlObj.origin;
  const homepagePath = `${finalUrlObj.pathname}${finalUrlObj.search}` || '/';

  const endpointUrls = {
    robots: `${origin}/robots.txt`,
    llms: `${origin}/llms.txt`,
    llmsFull: `${origin}/llms-full.txt`,
    agentManifest: `${origin}/agent-manifest.json`,
    wellKnownAgent: `${origin}/.well-known/agent.json`,
    sitemap: `${origin}/sitemap.xml`,
  };

  const metadataFetch = { ...fetchBase, maxBytes: LIMITS.metadataMaxBytes, headers: { accept: TEXT_ACCEPT } };
  const robotsPromise = settings.checkAiBots
    ? fetchResource(endpointUrls.robots, { ...metadataFetch, maxBytes: LIMITS.sitemapMaxBytes })
    : Promise.resolve(null);

  const [robotsRes, llmsRes, llmsFullRes, agentManifestRes, wellKnownAgentRes, sitemapRootRes] = await Promise.all([
    robotsPromise,
    fetchResource(endpointUrls.llms, metadataFetch),
    fetchResource(endpointUrls.llmsFull, metadataFetch),
    fetchResource(endpointUrls.agentManifest, metadataFetch),
    fetchResource(endpointUrls.wellKnownAgent, metadataFetch),
    fetchResource(endpointUrls.sitemap, { ...metadataFetch, maxBytes: LIMITS.sitemapMaxBytes }),
  ]);

  const html = analyzeHtml(home.body, home.finalUrl);
  const parsedRobots =
    robotsRes && isSuccessfulResponse(robotsRes) && !looksLikeHtml(robotsRes.body, robotsRes.contentType)
      ? parseRobotsTxt(robotsRes.body || '')
      : null;

  const robotsDetail = buildRobotsDetail({
    resource: robotsRes || {
      reachable: false,
      url: endpointUrls.robots,
      finalUrl: null,
      status: null,
      contentType: '',
      bytes: 0,
      error: null,
    },
    checkAiBots: settings.checkAiBots,
    parsedRobots,
    targetPath: homepagePath,
    robotsUrl: endpointUrls.robots,
  });

  const files = {
    llmsTxt: inspectTextFile(llmsRes, { withSummary: true }),
    llmsFullTxt: inspectTextFile(llmsFullRes),
    agentManifest: inspectAgentManifest(wellKnownAgentRes, agentManifestRes),
    sitemapXml: null,
  };

  // Sitemap: try /sitemap.xml first, then up to two Sitemap: URLs declared in robots.txt.
  let sitemapInfo = inspectSitemap(sitemapRootRes);
  let sitemapSource = 'root';
  const fallbackTried = [];

  if (!sitemapInfo.found && robotsDetail.found && robotsDetail.sitemaps.length > 0) {
    const candidates = [];
    for (const rawCandidate of robotsDetail.sitemaps) {
      let resolved;
      try {
        resolved = new URL(rawCandidate, `${origin}/robots.txt`).href;
      } catch {
        continue;
      }
      if (resolved !== endpointUrls.sitemap && !candidates.includes(resolved)) candidates.push(resolved);
      if (candidates.length >= 2) break;
    }

    for (const candidate of candidates) {
      const candidateRes = await fetchResource(candidate, {
        ...fetchBase,
        maxBytes: LIMITS.sitemapMaxBytes,
        headers: { accept: TEXT_ACCEPT },
      });
      const candidateInfo = inspectSitemap(candidateRes);
      fallbackTried.push({
        url: candidate,
        state: candidateInfo.state,
        httpStatus: candidateInfo.httpStatus,
      });
      if (candidateInfo.found) {
        sitemapInfo = candidateInfo;
        sitemapSource = 'robots.txt';
        break;
      }
    }
  }
  files.sitemapXml = { ...sitemapInfo, source: sitemapSource, fallbackTried };

  // -------------------------------------------------------------------------
  // Build checks and recommendations
  // -------------------------------------------------------------------------

  const checks = [];
  const recommendations = [];

  const addCheck = ({
    id,
    category,
    label,
    points,
    maxPoints,
    passMessage,
    partialMessage,
    failMessage,
    recommendation,
  }) => {
    let status;
    let message;
    if (points >= maxPoints) {
      status = 'pass';
      message = passMessage;
    } else if (points > 0) {
      status = 'partial';
      message = partialMessage || failMessage || passMessage;
    } else {
      status = 'fail';
      message = failMessage || passMessage;
    }

    checks.push({
      id,
      category,
      label,
      status,
      points: Math.max(0, Math.min(maxPoints, points)),
      maxPoints,
      message,
    });

    if (status !== 'pass' && recommendation && settings.includeRecommendations) {
      recommendations.push({
        ...recommendation,
        category,
        impactPoints: Math.max(0, maxPoints - Math.max(0, Math.min(maxPoints, points))),
        priority: 0,
      });
    }
  };

  const addSkipped = (id, category, label) => {
    checks.push({
      id,
      category,
      label,
      status: 'skipped',
      points: 0,
      maxPoints: 0,
      message: 'Skipped because checkAiBots is false.',
    });
  };

  const siteName = html.title || new URL(origin).hostname;
  const safeSiteName = escapeHtmlAttribute(siteName);
  const safeOrigin = escapeHtmlAttribute(origin);

  // --- AI discovery files (24 points) --------------------------------------

  const llms = files.llmsTxt;
  const describeFileFailure = (info) => {
    switch (info.state) {
      case 'missing':
        return `No file found (HTTP ${info.httpStatus ?? 'none'}).`;
      case 'http_error':
        return `Request returned HTTP ${info.httpStatus ?? 'error'}.`;
      case 'html_response':
        return 'The server returned HTML instead of Markdown or plain text.';
      case 'empty':
        return 'The file was empty.';
      case 'timeout':
        return `The request timed out (${info.errorCode || 'TIMEOUT'}).`;
      case 'network_error':
        return `The request failed at the network layer (${info.errorCode || 'NETWORK_ERROR'}).`;
      case 'invalid_xml':
        return 'The response was not a sitemap XML document with at least one <loc> entry.';
      case 'invalid_json':
        return 'The response was not valid JSON.';
      case 'invalid_structure':
        return 'The JSON manifest must be an object, not an array or scalar.';
      case 'empty_object':
        return 'The JSON manifest is an empty object and declares no fields.';
      default:
        return `File unavailable (${info.state}).`;
    }
  };

  addCheck({
    id: 'llms-txt',
    category: 'ai_discovery',
    label: '/llms.txt',
    points: !llms.found ? 0 : llms.hasH1 ? 12 : 8,
    maxPoints: SCORE_WEIGHTS.llmsTxt,
    passMessage: `Found ${llms.url} (${llms.bytes} bytes, H1 "${llms.title}", ${llms.linkCount} Markdown links).`,
    partialMessage: `Found ${llms.url} (${llms.bytes} bytes, ${llms.linkCount} Markdown links) but no top-level "# Title" heading.`,
    failMessage: `No usable /llms.txt at ${origin}/llms.txt. ${describeFileFailure(llms)}`,
    recommendation: llms.found
      ? {
          id: 'add-llms-txt-heading',
          severity: 'medium',
          title: 'Add a top-level H1 to /llms.txt',
          action: `Start ${llms.url} with a single Markdown H1 naming the site or product, followed by a blockquote summary and links to key pages.`,
          example: `# ${safeSiteName}\n\n> One-sentence summary of what this site offers.\n\n## Key pages\n- [Home](${origin}/)\n- [Documentation](${origin}/docs)\n- [Pricing](${origin}/pricing)`,
        }
      : {
          id: 'publish-llms-txt',
          severity: 'high',
          title: 'Publish /llms.txt',
          action: `Create ${origin}/llms.txt as UTF-8 Markdown with one H1, a blockquote summary, and links to your most important pages. Serve it with HTTP 200 and a text/plain or text/markdown content type.`,
          example: `# ${safeSiteName}\n\n> One-sentence summary of what this site offers.\n\n## Key pages\n- [Home](${origin}/)\n- [Documentation](${origin}/docs)\n- [Pricing](${origin}/pricing)`,
        },
  });

  const llmsFull = files.llmsFullTxt;
  addCheck({
    id: 'llms-full-txt',
    category: 'ai_discovery',
    label: '/llms-full.txt',
    points: llmsFull.found ? 4 : 0,
    maxPoints: SCORE_WEIGHTS.llmsFullTxt,
    passMessage: `Found ${llmsFull.url} (${llmsFull.bytes} bytes, ${llmsFull.linkCount} Markdown links).`,
    failMessage: `No usable /llms-full.txt at ${origin}/llms-full.txt. ${describeFileFailure(llmsFull)}`,
    recommendation: {
      id: 'publish-llms-full-txt',
      severity: 'low',
      title: 'Publish /llms-full.txt for deeper context',
      action: `Add ${origin}/llms-full.txt as an expanded Markdown version of your llms.txt with full documentation, product details, and FAQs. Serve it as UTF-8 text/markdown or text/plain.`,
      example: `# ${safeSiteName} — Full Reference\n\n## Product overview\nDetailed description of the product, audience, and core workflows.\n\n## Frequently asked questions\nAnswers to the questions buyers and AI assistants ask most.`,
    },
  });

  const manifest = files.agentManifest;
  addCheck({
    id: 'agent-manifest',
    category: 'ai_discovery',
    label: 'Agent manifest',
    points: manifest.found ? 4 : 0,
    maxPoints: SCORE_WEIGHTS.agentManifest,
    passMessage: `Found a valid agent manifest at ${manifest.url} (${manifest.source === 'well-known' ? 'well-known URI' : '/agent-manifest.json'}; keys: ${manifest.keys.slice(0, 8).join(', ') || 'none'}).`,
    failMessage: `No valid agent manifest found at ${origin}/.well-known/agent.json or ${origin}/agent-manifest.json (${manifest.state}).`,
    recommendation: {
      id: 'publish-agent-manifest',
      severity: 'medium',
      title: 'Publish an agent manifest',
      action: `Publish a JSON object at ${origin}/.well-known/agent.json (preferred) or ${origin}/agent-manifest.json describing the site or agent, its canonical URL, capabilities, and contact. Serve it with HTTP 200 and application/json.`,
      example: `{\n  "name": "${safeSiteName}",\n  "description": "What this site or agent does",\n  "url": "${origin}/",\n  "capabilities": ["search", "browse"],\n  "contact": "mailto:hello@${new URL(origin).hostname}"\n}`,
    },
  });

  const sitemap = files.sitemapXml;
  addCheck({
    id: 'sitemap-xml',
    category: 'ai_discovery',
    label: 'XML sitemap',
    points: sitemap.found ? 4 : 0,
    maxPoints: SCORE_WEIGHTS.sitemapXml,
    passMessage: sitemap.found
      ? `Found a valid ${sitemap.kind} with ${sitemap.urlCount} <loc> entries at ${sitemap.url} (source: ${sitemap.source === 'robots.txt' ? 'robots.txt Sitemap directive' : '/sitemap.xml'}).`
      : '',
    failMessage: `No valid XML sitemap with <loc> entries found at ${origin}/sitemap.xml. ${describeFileFailure(sitemap)}`,
    recommendation: {
      id: 'publish-sitemap-xml',
      severity: 'medium',
      title: 'Publish /sitemap.xml',
      action: `Generate a UTF-8 XML sitemap at ${origin}/sitemap.xml using <urlset> (or <sitemapindex> for large sites) with one <loc> per canonical URL, and advertise it in robots.txt with "Sitemap: ${origin}/sitemap.xml".`,
      example: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${origin}/</loc></url>\n  <url><loc>${origin}/docs</loc></url>\n</urlset>`,
    },
  });

  // --- AI crawler access (28 points, optional) -----------------------------

  if (!settings.checkAiBots) {
    addSkipped('robots-txt', 'ai_crawler_access', '/robots.txt');
    for (const bot of AI_BOTS) {
      addSkipped(`ai-bot-${bot.id}`, 'ai_crawler_access', `${bot.userAgent} access`);
    }
  } else {
    const robots = robotsDetail;
    const robotsBlockedRecommendation = {
      id: robots.state === 'invalid' ? 'fix-robots-txt' : robots.state === 'absent' ? 'publish-robots-txt' : 'fix-robots-txt',
      severity: robots.state === 'unavailable' ? 'high' : robots.state === 'invalid' ? 'medium' : 'low',
      title: robots.state === 'absent' ? 'Publish an explicit /robots.txt' : 'Serve a valid /robots.txt',
      action:
        robots.state === 'absent'
          ? `Add ${origin}/robots.txt with explicit Allow or Disallow groups for AI crawlers and a "Sitemap: ${origin}/sitemap.xml" line. Without a file, crawlers are allowed by default, but you lose control and discoverability signals.`
          : robots.state === 'invalid'
            ? `Serve ${origin}/robots.txt as UTF-8 text/plain with robots directives, not an HTML page. Include explicit groups for GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot, Google-Extended, and CCBot.`
            : `Make ${origin}/robots.txt return HTTP 200 text/plain. A 5xx, 408, or 429 response is treated by crawlers as a temporary full disallow, so AI crawlers may stop accessing the site.`,
      example: `User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nSitemap: ${origin}/sitemap.xml`,
    };

    let robotsMessage;
    if (robots.state === 'found') {
      robotsMessage = `Found ${robots.url}${robots.httpStatus ? ` (HTTP ${robots.httpStatus})` : ''} with ${robots.groupCount} user-agent group(s).`;
    } else if (robots.state === 'absent') {
      robotsMessage = `No robots.txt found (HTTP ${robots.httpStatus ?? 'none'}); AI crawlers are allowed by default for ${robots.evaluatedPath}.`;
    } else if (robots.state === 'invalid') {
      robotsMessage = `robots.txt returned HTML instead of robots directives; crawlers fall back to allow-all, but the file is not a valid policy.`;
    } else {
      robotsMessage = `Could not verify robots.txt (${robots.errorCode || `HTTP ${robots.httpStatus ?? 'none'}`}); crawlers may treat the site as disallowed.`;
    }

    addCheck({
      id: 'robots-txt',
      category: 'ai_crawler_access',
      label: '/robots.txt',
      points: robots.state === 'found' ? 4 : 0,
      maxPoints: SCORE_WEIGHTS.robotsTxt,
      passMessage: robotsMessage,
      failMessage: robotsMessage,
      recommendation: robotsBlockedRecommendation,
    });

    for (const bot of AI_BOTS) {
      const info = robots.bots.find((entry) => entry.id === bot.id) || publicBot(bot, null, 'unavailable');
      const botExample = `User-agent: ${bot.userAgent}\nAllow: /`;

      let points = 0;
      let passMessage = '';
      let failMessage = '';
      if (info.allowed === true) {
        points = bot.weight;
        passMessage =
          info.source === 'default'
            ? `${bot.userAgent} is allowed by default because no robots.txt rule applies to ${robots.evaluatedPath}.`
            : `${bot.userAgent} is allowed for ${robots.evaluatedPath} by "${info.matchedRule}" (${info.source} group).`;
      } else if (info.allowed === false) {
        failMessage = `${bot.userAgent} is blocked for ${robots.evaluatedPath} by "${info.matchedRule}" (${info.source} group).`;
      } else {
        failMessage = `Could not determine ${bot.userAgent} access because robots.txt was unavailable (${robots.errorCode || `HTTP ${robots.httpStatus ?? 'none'}`}).`;
      }

      addCheck({
        id: `ai-bot-${bot.id}`,
        category: 'ai_crawler_access',
        label: `${bot.userAgent} access`,
        points,
        maxPoints: bot.weight,
        passMessage,
        failMessage,
        recommendation: {
          id: `allow-ai-bot-${bot.id}`,
          severity: bot.core ? 'high' : 'medium',
          title: `Allow ${bot.userAgent} in robots.txt`,
          action:
            info.allowed === false
              ? `${bot.userAgent} (${bot.label}) is blocked by "${info.matchedRule}". Add a dedicated group for ${bot.userAgent}; a specific group overrides User-agent: *.`
              : `${bot.userAgent} (${bot.label}) access could not be confirmed. Make ${origin}/robots.txt return HTTP 200 text/plain, then add an explicit group allowing ${bot.userAgent}.`,
          example: botExample,
        },
      });
    }
  }

  // --- Structured data (12 points) -----------------------------------------

  const jsonLd = html.jsonLd;
  addCheck({
    id: 'json-ld-schema-context',
    category: 'structured_data',
    label: 'JSON-LD with schema.org context',
    points: jsonLd.schemaOrgBlocks > 0 ? 6 : jsonLd.validBlocks > 0 ? 3 : 0,
    maxPoints: SCORE_WEIGHTS.jsonLdSchemaContext,
    passMessage: `Found ${jsonLd.schemaOrgBlocks} JSON-LD block(s) with a schema.org @context.`,
    partialMessage: `Found ${jsonLd.validBlocks} parseable JSON-LD block(s), but none declares a schema.org @context.`,
    failMessage:
      jsonLd.invalidBlocks > 0
        ? `Found ${jsonLd.invalidBlocks} JSON-LD script block(s), but none could be parsed as valid JSON with a schema.org @context.`
        : 'No JSON-LD script blocks with application/ld+json were found.',
    recommendation:
      jsonLd.validBlocks > 0
        ? {
            id: 'add-schema-org-context',
            severity: 'medium',
            title: 'Add a schema.org @context to JSON-LD',
            action: 'Add "@context": "https://schema.org" to each structured data block so search and AI engines can interpret the declared entities.',
            example: `{\n  "@context": "https://schema.org",\n  "@type": "WebPage",\n  "name": "${safeSiteName}",\n  "url": "${origin}/"\n}`,
          }
        : {
            id: 'add-json-ld',
            severity: 'high',
            title: 'Add valid schema.org JSON-LD',
            action:
              jsonLd.invalidBlocks > 0
                ? 'Fix the JSON syntax inside your application/ld+json script blocks, then validate them with a structured data testing tool. Include a schema.org @context.'
                : `Add an application/ld+json script to the <head> of ${origin}/ describing at least your Organization and WebSite (or WebPage).`,
            example: `{\n  "@context": "https://schema.org",\n  "@graph": [\n    { "@type": "Organization", "name": "${safeSiteName}", "url": "${origin}/" },\n    { "@type": "WebSite", "name": "${safeSiteName}", "url": "${origin}/" }\n  ]\n}`,
          },
  });

  addCheck({
    id: 'json-ld-recognized-types',
    category: 'structured_data',
    label: 'Recognized schema.org types',
    points: jsonLd.recognizedTypes.length > 0 ? 6 : 0,
    maxPoints: SCORE_WEIGHTS.jsonLdRecognizedTypes,
    passMessage: `Recognized schema.org @type value(s): ${jsonLd.recognizedTypes.slice(0, 8).join(', ')}.`,
    failMessage:
      jsonLd.types.length > 0
        ? `JSON-LD @type value(s) "${jsonLd.types.slice(0, 8).join(', ')}" did not match the audited schema.org vocabulary.`
        : 'No schema.org @type declarations were found.',
    recommendation: {
      id: 'add-json-ld-types',
      severity: 'high',
      title: 'Declare recognized schema.org types',
      action:
        'Use standard schema.org types such as Organization, WebSite, WebPage, Article, Product, FAQPage, or BreadcrumbList in your JSON-LD so AI systems can identify the page and its entities.',
      example: `{\n  "@context": "https://schema.org",\n  "@type": "WebPage",\n  "name": "${safeSiteName}",\n  "url": "${origin}/",\n  "isPartOf": { "@type": "WebSite", "url": "${origin}/" }\n}`,
    },
  });

  // --- Open Graph metadata (8 points) --------------------------------------

  const ogTag = (property, content) => `<meta property="${property}" content="${escapeHtmlAttribute(content)}">`;

  addCheck({
    id: 'og-title',
    category: 'open_graph',
    label: 'og:title',
    points: html.og.title ? 2 : 0,
    maxPoints: SCORE_WEIGHTS.ogTitle,
    passMessage: `og:title is present ("${html.og.title}").`,
    failMessage: 'Missing or empty og:title meta tag.',
    recommendation: {
      id: 'add-og-title',
      severity: 'medium',
      title: 'Add og:title',
      action: 'Add an Open Graph title to the <head>. It is used by social cards, chat previews, and AI agents that summarize shared links.',
      example: ogTag('og:title', html.title || siteName),
    },
  });

  addCheck({
    id: 'og-description',
    category: 'open_graph',
    label: 'og:description',
    points: html.og.description ? 2 : 0,
    maxPoints: SCORE_WEIGHTS.ogDescription,
    passMessage: `og:description is present (${html.og.description.length} characters).`,
    failMessage: 'Missing or empty og:description meta tag.',
    recommendation: {
      id: 'add-og-description',
      severity: 'medium',
      title: 'Add og:description',
      action: 'Add a concise Open Graph description (roughly 50-160 characters) that states what the page offers and who it is for.',
      example: ogTag(
        'og:description',
        html.metaDescription || 'Concise summary of the page value proposition for link previews and AI agents.',
      ),
    },
  });

  addCheck({
    id: 'og-image',
    category: 'open_graph',
    label: 'og:image',
    points: html.og.image ? 2 : 0,
    maxPoints: SCORE_WEIGHTS.ogImage,
    passMessage: `og:image is present (${html.og.image}).`,
    failMessage: 'Missing or empty og:image meta tag.',
    recommendation: {
      id: 'add-og-image',
      severity: 'medium',
      title: 'Add og:image',
      action: 'Publish a 1200x630 PNG or JPG social preview image and reference its absolute HTTPS URL with og:image.',
      example: ogTag('og:image', `${origin}/og-image.png`),
    },
  });

  addCheck({
    id: 'og-url',
    category: 'open_graph',
    label: 'og:url',
    points: html.og.url ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.ogUrl,
    passMessage: `og:url is present (${html.og.url}).`,
    failMessage: 'Missing or empty og:url meta tag.',
    recommendation: {
      id: 'add-og-url',
      severity: 'low',
      title: 'Add og:url',
      action: 'Set og:url to the canonical absolute URL of the page so previews and agents attribute the content correctly.',
      example: ogTag('og:url', html.canonical || home.finalUrl),
    },
  });

  addCheck({
    id: 'og-type',
    category: 'open_graph',
    label: 'og:type',
    points: html.og.type ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.ogType,
    passMessage: `og:type is present ("${html.og.type}").`,
    failMessage: 'Missing or empty og:type meta tag.',
    recommendation: {
      id: 'add-og-type',
      severity: 'low',
      title: 'Add og:type',
      action: 'Declare the Open Graph object type. Use "website" for homepages and landing pages, or "article" for editorial content.',
      example: ogTag('og:type', 'website'),
    },
  });

  // --- Core SEO metadata (8 points) ----------------------------------------

  const titleLength = html.titleLength;
  const titleInRange = titleLength >= 10 && titleLength <= 65;
  addCheck({
    id: 'meta-title',
    category: 'core_meta',
    label: '<title>',
    points: !html.title ? 0 : titleInRange ? 2 : 1,
    maxPoints: SCORE_WEIGHTS.metaTitle,
    passMessage: `Title is present and well sized (${titleLength} characters).`,
    partialMessage: `Title is present but ${titleLength} characters is outside the recommended 10-65 range.`,
    failMessage: 'Missing or empty <title> tag.',
    recommendation: html.title
      ? {
          id: 'optimize-title',
          severity: 'medium',
          title: 'Tighten the <title> length',
          action: `Rewrite the title to 10-65 characters. Lead with the primary topic and brand. Current title (${titleLength} characters): "${html.title}".`,
          example: `<title>${escapeHtmlAttribute(siteName.slice(0, 55))}</title>`,
        }
      : {
          id: 'add-title',
          severity: 'high',
          title: 'Add a descriptive <title>',
          action: 'Add a unique <title> of 10-65 characters inside <head>. It is the primary label search engines and AI agents use for the page.',
          example: `<title>${escapeHtmlAttribute(siteName.slice(0, 55))}</title>`,
        },
  });

  const descriptionLength = html.metaDescriptionLength;
  const descriptionInRange = descriptionLength >= 50 && descriptionLength <= 160;
  addCheck({
    id: 'meta-description',
    category: 'core_meta',
    label: 'Meta description',
    points: !html.metaDescription ? 0 : descriptionInRange ? 2 : 1,
    maxPoints: SCORE_WEIGHTS.metaDescription,
    passMessage: `Meta description is present and well sized (${descriptionLength} characters).`,
    partialMessage: `Meta description is present but ${descriptionLength} characters is outside the recommended 50-160 range.`,
    failMessage: 'Missing or empty meta description.',
    recommendation: html.metaDescription
      ? {
          id: 'optimize-meta-description',
          severity: 'medium',
          title: 'Tighten the meta description length',
          action: `Rewrite the meta description to 50-160 characters with a concrete value proposition and a reason to click. Current length: ${descriptionLength} characters.`,
          example: `<meta name="description" content="${escapeHtmlAttribute(html.metaDescription.slice(0, 160))}">`,
        }
      : {
          id: 'add-meta-description',
          severity: 'high',
          title: 'Add a meta description',
          action: 'Add a unique meta description of 50-160 characters summarizing the page. Search snippets and AI answer engines use it as a primary summary signal.',
          example: `<meta name="description" content="Practical resources for your audience. Replace this text with a 50-160 character summary of this page.">`,
        },
  });

  addCheck({
    id: 'meta-canonical',
    category: 'core_meta',
    label: 'Canonical URL',
    points: html.canonical ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.metaCanonical,
    passMessage: `Canonical URL is declared (${html.canonical}).`,
    failMessage: 'Missing <link rel="canonical">.',
    recommendation: {
      id: 'add-canonical',
      severity: 'medium',
      title: 'Declare a canonical URL',
      action: 'Add a canonical link in <head> pointing to the preferred absolute URL so duplicate query strings or mirrors do not split authority.',
      example: `<link rel="canonical" href="${escapeHtmlAttribute(html.canonical || home.finalUrl)}">`,
    },
  });

  addCheck({
    id: 'meta-viewport',
    category: 'core_meta',
    label: 'Viewport meta',
    points: html.viewport ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.metaViewport,
    passMessage: `Viewport meta tag is present ("${html.viewport}").`,
    failMessage: 'Missing viewport meta tag.',
    recommendation: {
      id: 'add-viewport',
      severity: 'low',
      title: 'Add a responsive viewport meta tag',
      action: 'Add a viewport meta tag to <head> so mobile browsers and mobile AI assistants render the page at device width.',
      example: '<meta name="viewport" content="width=device-width, initial-scale=1">',
    },
  });

  addCheck({
    id: 'html-lang',
    category: 'core_meta',
    label: 'HTML lang attribute',
    points: html.lang ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.htmlLang,
    passMessage: `The <html> element declares lang="${html.lang}".`,
    failMessage: 'The <html> element is missing a non-empty lang attribute.',
    recommendation: {
      id: 'add-html-lang',
      severity: 'low',
      title: 'Declare the page language',
      action: 'Add a valid BCP 47 language code to the <html> element (for example lang="en") to help screen readers, search engines, and language models.',
      example: '<html lang="en">',
    },
  });

  addCheck({
    id: 'meta-robots-indexable',
    category: 'core_meta',
    label: 'Indexability (meta robots)',
    points: html.indexable ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.metaRobotsIndexable,
    passMessage: html.robotsMeta
      ? `Indexing is not blocked (meta robots: "${html.robotsMeta}").`
      : 'No meta robots noindex directive; indexing is allowed.',
    failMessage: `Meta robots "${html.robotsMeta}" blocks search indexing.`,
    recommendation: {
      id: 'remove-noindex',
      severity: 'critical',
      title: 'Remove the noindex directive from this page',
      action: `The page declares "${html.robotsMeta}". Replace it with "index, follow" (or remove the tag) so search engines and AI answer engines can include this URL.`,
      example: '<meta name="robots" content="index, follow, max-image-preview:large">',
    },
  });

  // --- Heading hierarchy (6 points) ----------------------------------------

  const headings = html.headings;
  addCheck({
    id: 'heading-single-h1',
    category: 'headings',
    label: 'Single <h1>',
    points: headings.h1Count === 1 ? 3 : headings.h1Count > 1 ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.headingSingleH1,
    passMessage: `Exactly one <h1> found ("${headings.h1s[0]}").`,
    partialMessage: `Found ${headings.h1Count} <h1> elements; use exactly one to define the page topic.`,
    failMessage: 'No <h1> heading found.',
    recommendation: {
      id: 'fix-h1',
      severity: 'medium',
      title: headings.h1Count > 1 ? 'Use exactly one <h1>' : 'Add a single descriptive <h1>',
      action:
        headings.h1Count > 1
          ? `Found ${headings.h1Count} H1 headings. Keep one H1 that states the page topic and demote the others to H2 so the outline has a single root.`
          : `Add one H1 inside <main> that states the page topic using the words your audience and AI assistants search for. Current headings: ${headings.count}.`,
      example: `<h1>${escapeHtmlAttribute(siteName.slice(0, 80))}</h1>`,
    },
  });

  addCheck({
    id: 'heading-h2-structure',
    category: 'headings',
    label: 'Section headings (<h2>)',
    points: headings.h2Count > 0 ? 2 : 0,
    maxPoints: SCORE_WEIGHTS.headingH2,
    passMessage: `Found ${headings.h2Count} <h2> section heading(s).`,
    failMessage: 'No <h2> section headings found.',
    recommendation: {
      id: 'add-h2-sections',
      severity: 'medium',
      title: 'Structure the page with <h2> sections',
      action: 'Divide the main content into question- or topic-shaped H2 sections so readers and retrieval models can locate self-contained answers.',
      example: '<h2>What the product does</h2>\n<p>Explain the core workflow in two or three direct sentences.</p>\n<h2>Pricing and availability</h2>\n<p>State plans, constraints, and next steps.</p>',
    },
  });

  addCheck({
    id: 'heading-no-skipped-levels',
    category: 'headings',
    label: 'No skipped heading levels',
    points: headings.skippedLevels.length === 0 ? 1 : 0,
    maxPoints: SCORE_WEIGHTS.headingNoSkippedLevels,
    passMessage: 'Heading levels descend without skipping a level.',
    failMessage: `Heading levels skip: ${headings.skippedLevels.slice(0, 6).join(', ')}.`,
    recommendation: {
      id: 'fix-heading-levels',
      severity: 'low',
      title: 'Remove skipped heading levels',
      action: `Adjust the outline so each heading increases by at most one level (h1 -> h2 -> h3). Detected jumps: ${headings.skippedLevels.slice(0, 6).join(', ')}.`,
      example: '<h1>Page topic</h1>\n<h2>Main section</h2>\n<h3>Subsection</h3>',
    },
  });

  // --- Semantic HTML (6 points) --------------------------------------------

  const semanticChecks = [
    { id: 'semantic-main', key: 'main', label: 'Main landmark (<main>)', points: 2, example: '<main>\n  <h1>Page topic</h1>\n  <p>Primary content.</p>\n</main>' },
    { id: 'semantic-article', key: 'article', label: 'Article element (<article>)', points: 1, example: '<article>\n  <h1>Page topic</h1>\n  <p>Self-contained content.</p>\n</article>' },
    { id: 'semantic-header', key: 'header', label: 'Header element (<header>)', points: 1, example: '<header><nav aria-label="Primary"><a href="/">Home</a></nav></header>' },
    { id: 'semantic-nav', key: 'nav', label: 'Navigation element (<nav>)', points: 1, example: '<nav aria-label="Primary"><a href="/docs">Docs</a><a href="/pricing">Pricing</a></nav>' },
    { id: 'semantic-footer', key: 'footer', label: 'Footer element (<footer>)', points: 1, example: '<footer><p>Company name and contact details.</p></footer>' },
  ];

  for (const semanticCheck of semanticChecks) {
    const count = html.semantic[semanticCheck.key];
    addCheck({
      id: semanticCheck.id,
      category: 'semantic_html',
      label: semanticCheck.label,
      points: count > 0 ? semanticCheck.points : 0,
      maxPoints: semanticCheck.points,
      passMessage: `Found ${count} <${semanticCheck.key}> element(s).`,
      failMessage: `No <${semanticCheck.key}> element found.`,
      recommendation: {
        id: `add-${semanticCheck.key}-element`,
        severity: semanticCheck.key === 'main' ? 'medium' : 'low',
        title: `Add a <${semanticCheck.key}> ${semanticCheck.key === 'main' ? 'landmark' : 'element'}`,
        action: `Use <${semanticCheck.key}> to expose the page's ${semanticCheck.key} region semantically. Agents and accessibility tools rely on native landmarks to separate primary content from navigation and boilerplate.`,
        example: semanticCheck.example,
      },
    });
  }

  // --- Content quality (8 points) ------------------------------------------

  const content = html.content;
  const wordPoints = content.wordCount >= 300 ? 4 : content.wordCount >= 150 ? 2 : content.wordCount >= 50 ? 1 : 0;
  addCheck({
    id: 'content-word-count',
    category: 'content_signal',
    label: 'Substantive visible copy',
    points: wordPoints,
    maxPoints: SCORE_WEIGHTS.contentWords,
    passMessage: `Visible text contains ${content.wordCount} words (target: 300+).`,
    partialMessage: `Visible text contains ${content.wordCount} words; 300+ words gives AI systems enough context to understand and cite the page.`,
    failMessage: `Visible text contains only ${content.wordCount} words.`,
    recommendation: {
      id: 'expand-page-content',
      severity: 'medium',
      title: 'Add substantive page copy',
      action: `The page has ${content.wordCount} words of visible text. Add self-contained explanations of the offering, audience, use cases, pricing or constraints, and FAQs to reach at least 300 meaningful words.`,
      example: '<h2>What this page covers</h2>\n<p>Explain who the page is for, the problem it solves, how it works, and what a visitor should do next.</p>',
    },
  });

  const ratio = content.textToHtmlRatio;
  const ratioPoints = ratio >= 0.1 ? 4 : ratio >= 0.05 ? 2 : ratio >= 0.02 ? 1 : 0;
  const ratioPercent = (ratio * 100).toFixed(1);
  addCheck({
    id: 'text-to-html-ratio',
    category: 'content_signal',
    label: 'Text-to-HTML ratio',
    points: ratioPoints,
    maxPoints: SCORE_WEIGHTS.textToHtmlRatio,
    passMessage: `Visible text is ${ratioPercent}% of the HTML document (${content.textLength} text chars / ${content.htmlLength} HTML chars; target: 10%+).`,
    partialMessage: `Visible text is ${ratioPercent}% of the HTML document (${content.textLength} text chars / ${content.htmlLength} HTML chars); aim for 10%+ for a strong signal-to-noise ratio.`,
    failMessage: `Visible text is only ${ratioPercent}% of the HTML document (${content.textLength} text chars / ${content.htmlLength} HTML chars).`,
    recommendation: {
      id: 'improve-text-to-html-ratio',
      severity: 'medium',
      title: 'Improve the text-to-HTML ratio',
      action: `Only ${ratioPercent}% of this document is visible text. Server-render the core copy, trim inline scripts and styles, and remove wrapper divs so meaningful text makes up at least 10% of the HTML.`,
      example: '<main>\n  <article>\n    <h1>Page topic</h1>\n    <p>Server-rendered explanatory copy that answers the visitor question directly.</p>\n  </article>\n</main>',
    },
  });

  // -------------------------------------------------------------------------
  // Score, summary, ordering, and result
  // -------------------------------------------------------------------------

  const { breakdown, rawScore, maxPossibleScore } = buildScoreBreakdown(checks, settings.checkAiBots);
  const score = maxPossibleScore > 0 ? Math.max(0, Math.min(100, Math.round((rawScore / maxPossibleScore) * 100))) : 0;
  const summary = {
    passed: checks.filter((check) => check.status === 'pass').length,
    partial: checks.filter((check) => check.status === 'partial').length,
    failed: checks.filter((check) => check.status === 'fail').length,
    skipped: checks.filter((check) => check.status === 'skipped').length,
    totalChecks: checks.length,
  };

  recommendations.sort((a, b) => {
    const severityDelta = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
    if (severityDelta !== 0) return severityDelta;
    return b.impactPoints - a.impactPoints;
  });
  recommendations.forEach((recommendation, index) => {
    recommendation.priority = index + 1;
  });

  return {
    url: displayUrl,
    finalUrl: home.finalUrl,
    origin,
    auditedAt,
    status: 'completed',
    billable: true,
    httpStatus: home.status,
    responseTimeMs: home.elapsedMs,
    score,
    rawScore,
    maxPossibleScore,
    grade: scoreToGrade(score),
    scoreBreakdown: breakdown,
    checks,
    summary,
    details: {
      homepage: {
        contentType: home.contentType || null,
        bytes: home.bytes,
        truncated: home.truncated,
        redirectCount: home.redirects.length,
      },
      html,
      robots: robotsDetail,
      files,
    },
    recommendations,
    error: null,
    engineVersion: ENGINE_VERSION,
  };
}

// ---------------------------------------------------------------------------
// Concurrent batch queue
// ---------------------------------------------------------------------------

/**
 * Audit 1-500 URLs with a bounded worker pool. Results keep the same order as
 * the input. `runtime.onResult(result, index)` is awaited as each URL finishes,
 * which lets the Actor push to the dataset and charge per completed audit.
 * `runtime.allowPrivateNetworks` is a trusted-code-only test hook.
 */
export async function runAuditBatch(input, runtime = {}) {
  const normalized = normalizeInput(input);
  const settings = {
    maxConcurrency: normalized.maxConcurrency,
    timeoutMs: normalized.timeoutMs,
    checkAiBots: normalized.checkAiBots,
    includeRecommendations: normalized.includeRecommendations,
    allowPrivateNetworks: runtime?.allowPrivateNetworks === true,
  };
  const onResult = typeof runtime?.onResult === 'function' ? runtime.onResult : null;
  const urls = normalized.urls;
  const results = new Array(urls.length);
  const startedAt = Date.now();
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= urls.length) return;
      const result = await auditUrl(urls[index], settings);
      results[index] = result;
      if (onResult) await onResult(result, index);
    }
  }

  const workerCount = Math.min(settings.maxConcurrency, urls.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const finishedAt = Date.now();
  const completed = results.filter((result) => result.status === 'completed').length;
  const billable = results.filter((result) => result.billable).length;

  return {
    results,
    meta: {
      engineVersion: ENGINE_VERSION,
      totalUrls: urls.length,
      completed,
      failed: urls.length - completed,
      billable,
      maxConcurrency: settings.maxConcurrency,
      timeoutMs: settings.timeoutMs,
      checkAiBots: settings.checkAiBots,
      includeRecommendations: settings.includeRecommendations,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      durationMs: finishedAt - startedAt,
    },
  };
}
