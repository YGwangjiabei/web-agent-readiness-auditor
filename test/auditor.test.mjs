import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  AI_BOTS,
  AuditInputError,
  ENGINE_VERSION,
  SafeUrlError,
  auditUrl,
  evaluateRobotsForBot,
  isPrivateIp,
  normalizeInput,
  parseRobotsTxt,
  parseSafeUrl,
  runAuditBatch,
  scoreToGrade,
} from '../src/auditor.js';
import { detectRunMode, parseCliArgs, runActorMode, runLocalCli } from '../src/main.js';

// ---------------------------------------------------------------------------
// Local HTTP mock-server fixtures
// ---------------------------------------------------------------------------

const BODY_PARAGRAPH =
  'Agent readiness is how easily AI assistants and autonomous agents can discover, understand, trust, and cite a website. Clear metadata, structured data, and descriptive headings reduce ambiguity while helping every visitor find the right answer quickly.';

function renderFullPage(origin) {
  const paragraphs = Array.from({ length: 9 }, () => `<p>${BODY_PARAGRAPH}</p>`).join('\n');
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'Organization', name: 'Acme', url: `${origin}/` },
      { '@type': 'WebSite', name: 'Acme Agent Readiness', url: `${origin}/` },
    ],
  });

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Acme Agent Readiness Field Guide</title>
  <meta name="description" content="Acme publishes practical guides on AI discoverability, structured data, and agent-ready web standards for modern teams.">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <link rel="canonical" href="${origin}/">
  <meta property="og:title" content="Acme Agent Readiness Field Guide">
  <meta property="og:description" content="Practical guides for AI discoverability and agent-ready websites.">
  <meta property="og:image" content="${origin}/og-image.png">
  <meta property="og:url" content="${origin}/">
  <meta property="og:type" content="website">
  <script type="application/ld+json">${jsonLd}</script>
</head>
<body>
  <header>
    <nav aria-label="Primary"><a href="/">Home</a> <a href="/guides">Guides</a></nav>
  </header>
  <main>
    <article>
      <h1>Agent Readiness Field Guide</h1>
      ${paragraphs}
      <section>
        <h2>Why AI discovery matters</h2>
        ${paragraphs}
        <p>${BODY_PARAGRAPH}</p>
        <h3>Clear structure wins citations</h3>
        <p>${BODY_PARAGRAPH}</p>
      </section>
      <section>
        <h2>Implementation checklist</h2>
        <p>${BODY_PARAGRAPH}</p>
      </section>
    </article>
  </main>
  <footer>
    <p>Acme Research, 2026. Contact the team for an agent readiness review.</p>
  </footer>
</body>
</html>`;
}

function renderLlmsTxt(origin) {
  return `# Acme Agent Readiness Guide

> Practical resources for making websites discoverable and usable by AI assistants and autonomous agents.

## Key pages
- [Home](${origin}/)
- [Field guide](${origin}/guides/agent-readiness)
- [Implementation checklist](${origin}/guides/checklist)

## Notes
- Prefer canonical URLs and the published XML sitemap.
- All documentation is public and requires no authentication.
`;
}

function renderLlmsFullTxt() {
  return `# Acme Agent Readiness Guide — Full Reference

## Product overview
Acme helps marketing and engineering teams publish clear, structured, machine-readable websites.

## Frequently asked questions
### What is agent readiness?
Agent readiness is the degree to which AI assistants can discover, parse, trust, and cite a website.
`;
}

function renderManifest(kind) {
  if (kind === 'well-known') {
    return JSON.stringify({
      name: 'Acme Agent Readiness Guide',
      description: 'Public resources for AI discoverability and agent-ready websites.',
      url: '/',
      capabilities: ['search', 'browse'],
    });
  }
  return JSON.stringify({
    name: 'Acme Agent Manifest',
    description: 'Legacy manifest path used by some agent directories.',
    version: '1.0',
  });
}

function renderSitemap(origin) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${origin}/</loc></url>
  <url><loc>${origin}/guides/agent-readiness</loc></url>
</urlset>
`;
}

function renderRobots(mode, origin, sitemapUrl) {
  const allowGroups = AI_BOTS.map((bot) => `User-agent: ${bot.userAgent}\nAllow: /`).join('\n\n');
  const blockGroups = AI_BOTS.map((bot) => `User-agent: ${bot.userAgent}\nDisallow: /`).join('\n\n');

  switch (mode) {
    case 'allow':
      return `${allowGroups}\n\nUser-agent: *\nAllow: /\n\nSitemap: ${sitemapUrl}\n`;
    case 'block-all':
      return `${blockGroups}\n\nSitemap: ${sitemapUrl}\n`;
    case 'wildcard-block':
      return `User-agent: *\nDisallow: /\n\nSitemap: ${sitemapUrl}\n`;
    case 'empty':
      return '';
    case 'invalid-html':
      return '<!doctype html><html><body>Not a robots file</body></html>';
    default:
      return `${allowGroups}\n\nSitemap: ${sitemapUrl}\n`;
  }
}

function send(res, status, contentType, body) {
  if (res.destroyed || res.writableEnded) return;
  const buffer = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': buffer.length,
    'cache-control': 'no-store',
  });
  res.end(buffer);
}

function waitForDelay(res, ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    res.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Build a mock website. Options:
 *   llms: false (404) or a custom markdown string
 *   llmsFull: false (404)
 *   manifest: 'both' | 'none' | 'well-known' | 'legacy' | 'invalid-json'
 *   robots: 'allow' | 'block-all' | 'wildcard-block' | 'empty' | 'invalid-html'
 *   sitemap: true | false | 'robots-only' (root 404, robots Sitemap points to /custom-sitemap.xml)
 *   homepageDelayMs: artificial latency on GET /
 *   stats: mutable object collecting homepageHits, active, maxActive, robotsHits
 */
function buildSiteHandler(config = {}) {
  const options = {
    llms: true,
    llmsFull: true,
    manifest: 'both',
    robots: 'allow',
    sitemap: true,
    homepageDelayMs: 0,
    stats: null,
    ...config,
  };

  const stats = options.stats || {};

  return (req, res) => {
    (async () => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const origin = `http://${req.headers.host}`;

      if (req.method !== 'GET') {
        send(res, 405, 'text/plain; charset=utf-8', 'Method Not Allowed');
        return;
      }

      if (url.pathname === '/') {
        stats.homepageHits = (stats.homepageHits || 0) + 1;
        stats.active = (stats.active || 0) + 1;
        stats.maxActive = Math.max(stats.maxActive || 0, stats.active);
        try {
          await waitForDelay(res, options.homepageDelayMs);
        } finally {
          stats.active -= 1;
        }
        send(res, 200, 'text/html; charset=utf-8', renderFullPage(origin));
        return;
      }

      if (url.pathname === '/robots.txt') {
        stats.robotsHits = (stats.robotsHits || 0) + 1;
        if (options.robots === 'absent') {
          send(res, 404, 'text/html; charset=utf-8', '<!doctype html><html><body>Not found</body></html>');
          return;
        }
        const sitemapUrl =
          options.sitemap === 'robots-only' ? `${origin}/custom-sitemap.xml` : `${origin}/sitemap.xml`;
        const body = renderRobots(options.robots, origin, sitemapUrl);
        send(res, 200, 'text/plain; charset=utf-8', body);
        return;
      }

      if (url.pathname === '/llms.txt') {
        if (options.llms === false) {
          send(res, 404, 'text/html; charset=utf-8', '<!doctype html><html><body>Not found</body></html>');
          return;
        }
        const body = typeof options.llms === 'string' ? options.llms : renderLlmsTxt(origin);
        send(res, 200, 'text/plain; charset=utf-8', body);
        return;
      }

      if (url.pathname === '/llms-full.txt') {
        if (options.llmsFull === false) {
          send(res, 404, 'text/html; charset=utf-8', '<!doctype html><html><body>Not found</body></html>');
          return;
        }
        send(res, 200, 'text/plain; charset=utf-8', renderLlmsFullTxt());
        return;
      }

      if (url.pathname === '/.well-known/agent.json') {
        if (options.manifest === 'both' || options.manifest === 'well-known') {
          send(res, 200, 'application/json; charset=utf-8', renderManifest('well-known'));
        } else if (options.manifest === 'invalid-json') {
          send(res, 200, 'application/json; charset=utf-8', '{ not valid json');
        } else {
          send(res, 404, 'application/json; charset=utf-8', '{"error":"not found"}');
        }
        return;
      }

      if (url.pathname === '/agent-manifest.json') {
        if (options.manifest === 'both' || options.manifest === 'legacy') {
          send(res, 200, 'application/json; charset=utf-8', renderManifest('legacy'));
        } else {
          send(res, 404, 'application/json; charset=utf-8', '{"error":"not found"}');
        }
        return;
      }

      if (url.pathname === '/sitemap.xml') {
        if (options.sitemap === false || options.sitemap === 'robots-only') {
          send(res, 404, 'text/html; charset=utf-8', '<!doctype html><html><body>Not found</body></html>');
          return;
        }
        send(res, 200, 'application/xml; charset=utf-8', renderSitemap(origin));
        return;
      }

      if (url.pathname === '/custom-sitemap.xml' && options.sitemap === 'robots-only') {
        send(res, 200, 'application/xml; charset=utf-8', renderSitemap(origin));
        return;
      }

      send(res, 404, 'text/html; charset=utf-8', '<!doctype html><html><body>Not found</body></html>');
    })().catch((error) => {
      send(res, 500, 'text/plain; charset=utf-8', `Mock server error: ${error.message}`);
    });
  };
}

async function startServer(handler) {
  const server = http.createServer(handler);
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    port: address.port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function withServer(handler, callback) {
  const server = await startServer(handler);
  try {
    return await callback(server);
  } finally {
    await server.close();
  }
}

// ---------------------------------------------------------------------------
// Unit tests: SSRF guard, robots parser, input normalization, mode detection
// ---------------------------------------------------------------------------

test('SSRF guard blocks private, reserved, credential, and non-HTTP targets', () => {
  const rejected = [
    ['ftp://example.com/file', 'UNSUPPORTED_PROTOCOL'],
    ['javascript:alert(1)', 'UNSUPPORTED_PROTOCOL'],
    ['not a url', 'INVALID_URL'],
    ['', 'INVALID_URL'],
    ['http://localhost/', 'BLOCKED_HOSTNAME'],
    ['http://api.localhost/', 'BLOCKED_HOSTNAME'],
    ['http://service.internal/', 'BLOCKED_HOSTNAME'],
    ['http://metadata.google.internal/', 'BLOCKED_HOSTNAME'],
    ['http://intranet/', 'BLOCKED_HOSTNAME'],
    ['http://127.0.0.1/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://10.1.2.3/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://172.16.5.4/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://192.168.0.10/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://169.254.169.254/latest/meta-data/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://100.64.0.1/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://0x7f000001/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://[::1]/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://[::ffff:127.0.0.1]/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://[fc00::1]/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['http://[fe80::1]/', 'BLOCKED_PRIVATE_ADDRESS'],
    ['https://user:pass@example.com/', 'CREDENTIALS_NOT_ALLOWED'],
  ];

  for (const [url, expectedCode] of rejected) {
    assert.throws(
      () => parseSafeUrl(url),
      (error) => error instanceof SafeUrlError && error.code === expectedCode,
      `${url} should be rejected with ${expectedCode}`,
    );
  }

  const normalized = parseSafeUrl('https://Example.com:8443/path?x=1#section');
  assert.equal(normalized.href, 'https://example.com:8443/path?x=1');

  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('169.254.169.254'), true);
  assert.equal(isPrivateIp('10.0.0.1'), true);
  assert.equal(isPrivateIp('::1'), true);
  assert.equal(isPrivateIp('::ffff:10.0.0.1'), true);
  assert.equal(isPrivateIp('fd00:ec2::254'), true);
  assert.equal(isPrivateIp('8.8.8.8'), false);
  assert.equal(isPrivateIp('::ffff:8.8.8.8'), false);
  assert.equal(isPrivateIp('2606:4700:4700::1111'), false);

  // Trusted-code-only test hook permits the local mock server loopback address.
  const local = parseSafeUrl('http://127.0.0.1:8080/', { allowPrivateNetworks: true });
  assert.equal(local.href, 'http://127.0.0.1:8080/');
});

test('robots.txt parser honors specific groups, longest match, Allow ties, wildcards, and $ anchors', () => {
  const robots = `# Global rules
User-agent: *
Disallow: /private/
Allow: /private/public/
Disallow: /*.pdf$
Sitemap: https://example.com/sitemap.xml

User-agent: GPTBot
Disallow: /secret
Allow: /
`;
  const parsed = parseRobotsTxt(robots);
  assert.deepEqual(parsed.sitemaps, ['https://example.com/sitemap.xml']);
  assert.equal(parsed.groups.length, 2);

  // Specific GPTBot group overrides the wildcard group.
  const gptSecret = evaluateRobotsForBot(parsed, 'GPTBot', '/secret/page');
  assert.equal(gptSecret.allowed, false);
  assert.equal(gptSecret.source, 'specific');
  assert.equal(gptSecret.matchedRule, 'Disallow: /secret');
  assert.equal(gptSecret.ruleType, 'disallow');

  const gptOther = evaluateRobotsForBot(parsed, 'GPTBot', '/blog/post');
  assert.equal(gptOther.allowed, true);
  assert.equal(gptOther.matchedRule, 'Allow: /');

  // Unlisted agents fall back to the wildcard group.
  const claudePrivate = evaluateRobotsForBot(parsed, 'ClaudeBot', '/private/data');
  assert.equal(claudePrivate.allowed, false);
  assert.equal(claudePrivate.source, 'wildcard');

  const claudePublic = evaluateRobotsForBot(parsed, 'ClaudeBot', '/private/public/guide');
  assert.equal(claudePublic.allowed, true, 'longer Allow rule must win');
  assert.equal(claudePublic.matchedRule, 'Allow: /private/public/');

  const pdf = evaluateRobotsForBot(parsed, 'PerplexityBot', '/downloads/report.pdf');
  assert.equal(pdf.allowed, false);
  assert.equal(pdf.matchedRule, 'Disallow: /*.pdf$');

  const pdfWithQuery = evaluateRobotsForBot(parsed, 'PerplexityBot', '/downloads/report.pdf?download=1');
  assert.equal(pdfWithQuery.allowed, true, '$ anchor must not match trailing query data');

  const noMatch = evaluateRobotsForBot(parsed, 'PerplexityBot', '/about');
  assert.equal(noMatch.allowed, true);
  assert.equal(noMatch.source, 'wildcard');
  assert.equal(noMatch.matchedRule, null);

  // Equal-length Allow and Disallow: Allow wins.
  const tie = parseRobotsTxt('User-agent: *\nDisallow: /same\nAllow: /same\n');
  assert.equal(evaluateRobotsForBot(tie, 'GPTBot', '/same').allowed, true);

  // Empty Disallow means allow all; grouped User-agent lines share rules.
  const grouped = parseRobotsTxt('User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow:\n');
  assert.equal(grouped.groups.length, 1);
  assert.equal(evaluateRobotsForBot(grouped, 'ClaudeBot', '/anything').allowed, true);
  assert.equal(evaluateRobotsForBot(grouped, 'ClaudeBot', '/anything').source, 'specific');

  // No matching group at all means allowed by default.
  const empty = parseRobotsTxt('');
  const fallback = evaluateRobotsForBot(empty, 'GPTBot', '/');
  assert.equal(fallback.allowed, true);
  assert.equal(fallback.source, 'default');
});

test('normalizeInput validates limits and never accepts allowPrivateNetworks from JSON', () => {
  const normalized = normalizeInput({
    urls: ['https://example.com'],
    allowPrivateNetworks: true,
    timeoutMs: 1,
    maxConcurrency: 999,
    checkAiBots: 'false',
  });
  assert.equal(normalized.timeoutMs, 250);
  assert.equal(normalized.maxConcurrency, 20);
  assert.equal(normalized.checkAiBots, false);
  assert.equal('allowPrivateNetworks' in normalized, false);

  assert.throws(() => normalizeInput({ urls: [] }), AuditInputError);
  assert.throws(() => normalizeInput({}), AuditInputError);
  assert.throws(() => normalizeInput(null), AuditInputError);
  assert.throws(
    () => normalizeInput({ urls: Array.from({ length: 501 }, (_, index) => `https://example.com/${index}`) }),
    /at most 500/,
  );
  assert.equal(normalizeInput({ urls: 'https://a.example https://b.example' }).urls.length, 2);

  assert.equal(scoreToGrade(100), 'A');
  assert.equal(scoreToGrade(90), 'A');
  assert.equal(scoreToGrade(89), 'B');
  assert.equal(scoreToGrade(80), 'B');
  assert.equal(scoreToGrade(79), 'C');
  assert.equal(scoreToGrade(70), 'C');
  assert.equal(scoreToGrade(69), 'D');
  assert.equal(scoreToGrade(60), 'D');
  assert.equal(scoreToGrade(59), 'F');
});

test('CLI mode detection prefers Apify SDK only in an Apify runtime with no local args', () => {
  assert.equal(detectRunMode(parseCliArgs([]), {}), 'local');
  assert.equal(detectRunMode(parseCliArgs([]), { APIFY_IS_AT_HOME: '1' }), 'actor');
  assert.equal(detectRunMode(parseCliArgs([]), { APIFY_LOCAL_STORAGE_DIR: '/tmp/storage' }), 'actor');
  assert.equal(detectRunMode(parseCliArgs(['--urls', 'https://example.com']), { APIFY_IS_AT_HOME: '1' }), 'local');
  assert.equal(detectRunMode(parseCliArgs(['--local']), { APIFY_IS_AT_HOME: '1' }), 'local');
  assert.equal(detectRunMode(parseCliArgs(['--actor']), {}), 'actor');
  assert.equal(parseCliArgs(['--checkAiBots=false']).overrides.checkAiBots, false);
  assert.equal(parseCliArgs(['--no-recommendations']).overrides.includeRecommendations, false);
});

// ---------------------------------------------------------------------------
// End-to-end tests against local mock HTTP servers
// ---------------------------------------------------------------------------

test('full-score site earns 100/A with every check passing', async () => {
  await withServer(buildSiteHandler(), async (server) => {
    const { results, meta } = await runAuditBatch(
      { urls: [`${server.origin}/`], timeoutMs: 2000 },
      { allowPrivateNetworks: true },
    );
    const result = results[0];

    assert.equal(result.status, 'completed');
    assert.equal(result.billable, true);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.error, null);
    assert.equal(result.engineVersion, ENGINE_VERSION);
    assert.equal(result.score, 100);
    assert.equal(result.grade, 'A');
    assert.equal(result.rawScore, 100);
    assert.equal(result.maxPossibleScore, 100);

    assert.deepEqual(result.summary, { passed: 34, partial: 0, failed: 0, skipped: 0, totalChecks: 34 });
    assert.equal(result.checks.length, 34);
    for (const check of result.checks) {
      assert.equal(check.status, 'pass', `${check.id}: ${check.message}`);
      assert.equal(check.points, check.maxPoints, check.id);
    }
    assert.deepEqual(result.recommendations, []);

    for (const category of Object.values(result.scoreBreakdown)) {
      assert.equal(category.score, category.maxScore);
      assert.equal(category.percentage, 100);
    }

    const html = result.details.html;
    assert.equal(html.title, 'Acme Agent Readiness Field Guide');
    assert.equal(html.indexable, true);
    assert.equal(html.og.type, 'website');
    assert.equal(html.jsonLd.schemaOrgBlocks, 1);
    assert.ok(html.jsonLd.recognizedTypes.includes('Organization'));
    assert.ok(html.jsonLd.recognizedTypes.includes('WebSite'));
    assert.equal(html.headings.h1Count, 1);
    assert.equal(html.headings.h2Count, 2);
    assert.deepEqual(html.headings.skippedLevels, []);
    assert.ok(html.content.wordCount >= 300, `expected 300+ words, got ${html.content.wordCount}`);
    assert.ok(html.content.textToHtmlRatio >= 0.1, `expected ratio >= 0.1, got ${html.content.textToHtmlRatio}`);

    assert.equal(result.details.robots.state, 'found');
    assert.equal(result.details.robots.bots.length, AI_BOTS.length);
    for (const bot of result.details.robots.bots) {
      assert.equal(bot.allowed, true, bot.userAgent);
      assert.equal(bot.source, 'specific', bot.userAgent);
    }

    assert.equal(result.details.files.llmsTxt.found, true);
    assert.equal(result.details.files.llmsTxt.hasH1, true);
    assert.equal(result.details.files.llmsTxt.hasSummary, true);
    assert.equal(result.details.files.llmsFullTxt.found, true);
    assert.equal(result.details.files.agentManifest.found, true);
    assert.equal(result.details.files.agentManifest.source, 'well-known');
    assert.equal(result.details.files.sitemapXml.found, true);
    assert.equal(result.details.files.sitemapXml.source, 'root');
    assert.equal(result.details.files.sitemapXml.urlCount, 2);

    assert.equal(meta.totalUrls, 1);
    assert.equal(meta.completed, 1);
    assert.equal(meta.failed, 0);
    assert.equal(meta.billable, 1);
  });
});

test('site missing /llms.txt scores 88/B and gets a specific actionable fix', async () => {
  await withServer(buildSiteHandler({ llms: false }), async (server) => {
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 2000,
      allowPrivateNetworks: true,
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.score, 88);
    assert.equal(result.grade, 'B');
    assert.equal(result.rawScore, 88);
    assert.equal(result.maxPossibleScore, 100);
    assert.equal(result.summary.failed, 1);
    assert.equal(result.summary.passed, 33);

    const llmsCheck = result.checks.find((check) => check.id === 'llms-txt');
    assert.equal(llmsCheck.status, 'fail');
    assert.equal(llmsCheck.points, 0);
    assert.equal(llmsCheck.maxPoints, 12);
    assert.match(llmsCheck.message, /No usable \/llms\.txt/);

    assert.equal(result.details.files.llmsTxt.found, false);
    assert.equal(result.details.files.llmsTxt.state, 'missing');
    assert.equal(result.details.files.llmsTxt.httpStatus, 404);
    assert.equal(result.details.files.llmsFullTxt.found, true);

    assert.equal(result.recommendations.length, 1);
    const recommendation = result.recommendations[0];
    assert.equal(recommendation.id, 'publish-llms-txt');
    assert.equal(recommendation.category, 'ai_discovery');
    assert.equal(recommendation.priority, 1);
    assert.equal(recommendation.impactPoints, 12);
    assert.match(recommendation.action, /\/llms\.txt/);
    assert.match(recommendation.example, /^# /);
  });
});

test('site blocking AI crawlers in robots.txt scores 76/C and names every blocked bot', async () => {
  await withServer(buildSiteHandler({ robots: 'block-all' }), async (server) => {
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 2000,
      allowPrivateNetworks: true,
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.score, 76);
    assert.equal(result.grade, 'C');
    assert.equal(result.rawScore, 76);
    assert.equal(result.maxPossibleScore, 100);
    assert.equal(result.summary.failed, AI_BOTS.length);
    assert.equal(result.summary.passed, 28);

    assert.equal(result.details.robots.found, true);
    assert.equal(result.details.robots.state, 'found');
    for (const botInfo of result.details.robots.bots) {
      assert.equal(botInfo.allowed, false, botInfo.userAgent);
      assert.equal(botInfo.source, 'specific', botInfo.userAgent);
      assert.equal(botInfo.matchedRule, 'Disallow: /', botInfo.userAgent);
    }

    const robotsCheck = result.checks.find((check) => check.id === 'robots-txt');
    assert.equal(robotsCheck.status, 'pass');
    assert.equal(robotsCheck.points, 4);

    for (const bot of AI_BOTS) {
      const check = result.checks.find((entry) => entry.id === `ai-bot-${bot.id}`);
      assert.equal(check.status, 'fail', bot.userAgent);
      assert.equal(check.points, 0, bot.userAgent);
      assert.equal(check.maxPoints, bot.weight, bot.userAgent);
      assert.match(check.message, /blocked/);
    }

    assert.equal(result.recommendations.length, AI_BOTS.length);
    assert.ok(result.recommendations.every((entry) => entry.id.startsWith('allow-ai-bot-')));
    assert.equal(
      result.recommendations.reduce((sum, entry) => sum + entry.impactPoints, 0),
      24,
    );
    assert.ok(result.recommendations.every((entry) => /User-agent: /.test(entry.example)));
    assert.deepEqual(
      result.recommendations.map((entry) => entry.priority),
      Array.from({ length: AI_BOTS.length }, (_, index) => index + 1),
    );
  });
});

test('wildcard Disallow: / in robots.txt blocks every audited AI bot', async () => {
  await withServer(buildSiteHandler({ robots: 'wildcard-block' }), async (server) => {
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 2000,
      allowPrivateNetworks: true,
    });

    assert.equal(result.score, 76);
    assert.equal(result.grade, 'C');
    assert.ok(result.details.robots.bots.every((bot) => bot.allowed === false && bot.source === 'wildcard'));
    assert.equal(result.recommendations.filter((entry) => entry.id.startsWith('allow-ai-bot-')).length, AI_BOTS.length);
  });
});

test('timeout site ends quickly as a non-billable timeout result', async () => {
  await withServer(buildSiteHandler({ homepageDelayMs: 3000 }), async (server) => {
    const startedAt = performance.now();
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 300,
      allowPrivateNetworks: true,
      includeRecommendations: true,
    });
    const elapsedMs = performance.now() - startedAt;

    assert.equal(result.status, 'timeout');
    assert.equal(result.billable, false);
    assert.equal(result.score, 0);
    assert.equal(result.grade, 'F');
    assert.equal(result.httpStatus, null);
    assert.equal(result.finalUrl, null);
    assert.equal(result.error.code, 'TIMEOUT');
    assert.match(result.error.message, /300 ms/);
    assert.equal(result.checks.length, 0);
    assert.equal(result.summary.totalChecks, 0);
    assert.equal(result.recommendations.length, 1);
    assert.equal(result.recommendations[0].id, 'verify-url-accessibility');
    assert.equal(result.recommendations[0].priority, 1);
    assert.ok(elapsedMs < 2000, `timeout handling took ${elapsedMs.toFixed(0)} ms`);
  });
});

test('runAuditBatch limits concurrency, preserves order, and reports rejected URLs as non-billable', async () => {
  const stats = { homepageHits: 0, active: 0, maxActive: 0, robotsHits: 0 };
  await withServer(buildSiteHandler({ homepageDelayMs: 80, stats }), async (server) => {
    const urls = [
      `${server.origin}/?i=1`,
      `${server.origin}/?i=2`,
      `${server.origin}/?i=3`,
      'not-a-url',
      'ftp://example.com/file',
    ];
    const observed = [];

    const batch = await runAuditBatch(
      { urls, maxConcurrency: 2, timeoutMs: 2500 },
      {
        allowPrivateNetworks: true,
        onResult: async (result, index) => {
          observed.push({ index, status: result.status, billable: result.billable });
        },
      },
    );

    assert.equal(batch.results.length, 5);
    assert.deepEqual(batch.results.map((result) => result.url), urls);

    for (let index = 0; index < 3; index += 1) {
      assert.equal(batch.results[index].status, 'completed');
      assert.equal(batch.results[index].score, 100);
      assert.equal(batch.results[index].billable, true);
    }

    assert.equal(batch.results[3].status, 'rejected');
    assert.equal(batch.results[3].billable, false);
    assert.equal(batch.results[3].error.code, 'INVALID_URL');
    assert.equal(batch.results[3].score, 0);
    assert.equal(batch.results[3].grade, 'F');

    assert.equal(batch.results[4].status, 'rejected');
    assert.equal(batch.results[4].billable, false);
    assert.equal(batch.results[4].error.code, 'UNSUPPORTED_PROTOCOL');

    assert.equal(stats.maxActive, 2, 'worker pool must run exactly two homepage audits in parallel');
    assert.equal(stats.homepageHits, 3);
    assert.equal(stats.robotsHits, 3);
    assert.equal(observed.length, 5);
    assert.equal(observed.filter((entry) => entry.billable).length, 3);
    assert.deepEqual(
      observed.filter((entry) => entry.billable).map((entry) => entry.index).sort(),
      [0, 1, 2],
    );

    assert.equal(batch.meta.totalUrls, 5);
    assert.equal(batch.meta.completed, 3);
    assert.equal(batch.meta.failed, 2);
    assert.equal(batch.meta.billable, 3);
    assert.equal(batch.meta.maxConcurrency, 2);
  });
});

test('SSRF guard applies to batch input even when JSON tries to enable private networks', async () => {
  const stats = { homepageHits: 0, robotsHits: 0 };
  await withServer(buildSiteHandler({ stats }), async (server) => {
    const batch = await runAuditBatch({
      urls: [`${server.origin}/`],
      allowPrivateNetworks: true,
    });

    assert.equal(batch.results.length, 1);
    assert.equal(batch.results[0].status, 'rejected');
    assert.equal(batch.results[0].billable, false);
    assert.equal(batch.results[0].error.code, 'BLOCKED_PRIVATE_ADDRESS');
    assert.equal(batch.meta.billable, 0);
    assert.equal(stats.homepageHits, 0, 'no HTTP request may be sent to a loopback target');
  });
});

test('checkAiBots=false skips the 28-point category, makes no robots request, and rescales to 100', async () => {
  const stats = { homepageHits: 0, robotsHits: 0 };
  await withServer(buildSiteHandler({ stats }), async (server) => {
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 2000,
      checkAiBots: false,
      allowPrivateNetworks: true,
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.score, 100);
    assert.equal(result.grade, 'A');
    assert.equal(result.rawScore, 72);
    assert.equal(result.maxPossibleScore, 72);
    assert.equal(stats.robotsHits, 0, 'robots.txt must not be fetched when checkAiBots is false');

    assert.deepEqual(result.summary, { passed: 27, partial: 0, failed: 0, skipped: 7, totalChecks: 34 });
    assert.equal(result.scoreBreakdown.ai_crawler_access.skipped, true);
    assert.equal(result.scoreBreakdown.ai_crawler_access.maxScore, 0);
    assert.equal(result.scoreBreakdown.ai_crawler_access.percentage, null);
    assert.equal(result.scoreBreakdown.ai_discovery.percentage, 100);
    assert.equal(result.details.robots.checked, false);
    assert.equal(result.details.robots.state, 'skipped');
    assert.equal(result.details.robots.bots.length, 0);

    const accessChecks = result.checks.filter((check) => check.category === 'ai_crawler_access');
    assert.equal(accessChecks.length, 7);
    assert.ok(accessChecks.every((check) => check.status === 'skipped' && check.maxPoints === 0));
    assert.deepEqual(result.recommendations, []);
  });
});

test('includeRecommendations=false keeps diagnostics but empties recommendations', async () => {
  await withServer(buildSiteHandler({ llms: false }), async (server) => {
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 2000,
      includeRecommendations: false,
      allowPrivateNetworks: true,
    });

    assert.equal(result.score, 88);
    assert.equal(result.grade, 'B');
    assert.equal(result.summary.failed, 1);
    assert.equal(result.checks.find((check) => check.id === 'llms-txt').status, 'fail');
    assert.deepEqual(result.recommendations, []);
  });
});

test('legacy agent manifest, robots-declared sitemap, and heading-less llms.txt are handled correctly', async () => {
  await withServer(
    buildSiteHandler({
      manifest: 'legacy',
      sitemap: 'robots-only',
      llms: 'Acme guide\n\n> A summary without a top-level Markdown H1.\n\n- [Home](https://example.com/)\n',
    }),
    async (server) => {
      const result = await auditUrl(`${server.origin}/`, {
        timeoutMs: 2000,
        allowPrivateNetworks: true,
      });

      assert.equal(result.details.files.agentManifest.found, true);
      assert.equal(result.details.files.agentManifest.source, 'agent-manifest');
      assert.equal(result.details.files.agentManifest.url, `${server.origin}/agent-manifest.json`);

      assert.equal(result.details.files.sitemapXml.found, true);
      assert.equal(result.details.files.sitemapXml.source, 'robots.txt');
      assert.equal(result.details.files.sitemapXml.url, `${server.origin}/custom-sitemap.xml`);
      assert.equal(result.details.files.sitemapXml.urlCount, 2);
      assert.equal(result.details.files.sitemapXml.fallbackTried.length, 1);
      assert.equal(result.details.files.sitemapXml.fallbackTried[0].state, 'valid');

      const llmsCheck = result.checks.find((check) => check.id === 'llms-txt');
      assert.equal(llmsCheck.status, 'partial');
      assert.equal(llmsCheck.points, 8);
      assert.equal(llmsCheck.maxPoints, 12);
      assert.equal(result.score, 96);
      assert.equal(result.grade, 'A');
      assert.equal(result.summary.partial, 1);
      assert.ok(
        result.recommendations.some(
          (entry) => entry.id === 'add-llms-txt-heading' && entry.impactPoints === 4,
        ),
      );
    },
  );
});

test('unavailable robots.txt and 404 llms files produce actionable failures without crashing', async () => {
  await withServer(buildSiteHandler({ robots: 'absent', llms: false, llmsFull: false, manifest: 'none', sitemap: false }), async (server) => {
    const result = await auditUrl(`${server.origin}/`, {
      timeoutMs: 2000,
      allowPrivateNetworks: true,
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.billable, true);
    assert.equal(result.details.robots.state, 'absent');
    assert.ok(result.details.robots.bots.every((bot) => bot.allowed === true && bot.source === 'default'));

    const robotsCheck = result.checks.find((check) => check.id === 'robots-txt');
    assert.equal(robotsCheck.status, 'fail', 'missing robots.txt should still lose its 4 presence points');
    assert.equal(result.checks.find((check) => check.id === 'ai-bot-gptbot').status, 'pass');

    assert.equal(result.details.files.agentManifest.found, false);
    assert.equal(result.details.files.agentManifest.candidates.length, 2);
    assert.equal(result.details.files.sitemapXml.found, false);

    // Discovery 24 - 12 - 4 - 4 - 4 = 0; access: robots.txt missing (0) + bots allowed by default (24) = 24; on-page 48 => 72/C.
    assert.equal(result.rawScore, 72);
    assert.equal(result.score, 72);
    assert.equal(result.grade, 'C');
    const ids = result.recommendations.map((entry) => entry.id);
    for (const expected of [
      'publish-llms-txt',
      'publish-llms-full-txt',
      'publish-agent-manifest',
      'publish-sitemap-xml',
      'publish-robots-txt',
    ]) {
      assert.ok(ids.includes(expected), `missing recommendation ${expected}`);
    }
  });
});

// ---------------------------------------------------------------------------
// Apify SDK adapter tests (fake Actor; no cloud account or apify package needed)
// ---------------------------------------------------------------------------

function createFakeActor(input, overrides = {}) {
  const state = {
    calls: [],
    pushed: [],
    chargeAttempts: [],
    kv: {},
    failures: [],
  };
  const Actor = {
    init: async () => {
      state.calls.push('init');
    },
    getInput: async () => input,
    pushData: async (item) => {
      state.pushed.push(item);
    },
    charge: async (event) => {
      state.chargeAttempts.push(event);
    },
    setValue: async (key, value) => {
      state.kv[key] = value;
    },
    exit: async () => {
      state.calls.push('exit');
    },
    fail: async (message) => {
      state.failures.push(message);
    },
    ...overrides,
  };
  return { Actor, state };
}

async function captureConsole(callback) {
  const originalLog = console.log;
  const originalWarn = console.warn;
  const logs = [];
  const warnings = [];
  console.log = (...args) => {
    logs.push(args.map(String).join(' '));
  };
  console.warn = (...args) => {
    warnings.push(args.map(String).join(' '));
  };
  try {
    const value = await callback();
    return { value, logs, warnings };
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
}

test('Apify SDK adapter pushes every record and charges url-audited once per completed audit', async () => {
  await withServer(buildSiteHandler(), async (server) => {
    const input = {
      urls: [`${server.origin}/`, 'not-a-url', 'ftp://example.com/file'],
      maxConcurrency: 2,
      timeoutMs: 2000,
    };
    const { Actor, state } = createFakeActor(input);

    const { value: exitCode, logs, warnings } = await captureConsole(() =>
      runActorMode(Actor, { allowPrivateNetworks: true }),
    );

    assert.equal(exitCode, 0);
    assert.equal(warnings.length, 0);
    assert.ok(logs.some((line) => /pushed 3 dataset item\(s\)/.test(line)));
    assert.deepEqual(state.calls, ['init', 'exit']);
    assert.deepEqual(state.failures, []);
    assert.equal(state.pushed.length, 3);
    assert.equal(state.pushed[0].status, 'completed');
    assert.equal(state.pushed[0].score, 100);
    assert.equal(state.pushed[1].status, 'rejected');
    assert.equal(state.pushed[2].status, 'rejected');
    assert.deepEqual(state.chargeAttempts, [{ eventName: 'url-audited' }]);
    assert.equal(state.kv.AUDIT_SUMMARY.totalUrls, 3);
    assert.equal(state.kv.AUDIT_SUMMARY.completed, 1);
    assert.equal(state.kv.AUDIT_SUMMARY.failed, 2);
    assert.equal(state.kv.AUDIT_SUMMARY.billable, 1);
    assert.equal(state.kv.AUDIT_SUMMARY.urlAuditedCharges, 1);
    assert.equal(state.kv.AUDIT_SUMMARY.chargeFailures, 0);
    assert.equal(state.kv.AUDIT_SUMMARY.averageScore, 100);
  });
});

test('Apify SDK adapter keeps completed audits and reports chargeFailures when a charge call fails', async () => {
  await withServer(buildSiteHandler(), async (server) => {
    const input = { urls: [`${server.origin}/?a=1`, `${server.origin}/?a=2`], timeoutMs: 2000 };
    let attempts = 0;
    const { Actor, state } = createFakeActor(input, {
      charge: async (event) => {
        state.chargeAttempts.push(event);
        attempts += 1;
        if (attempts === 2) throw new Error('event not configured');
      },
    });

    const { value: exitCode, warnings } = await captureConsole(() =>
      runActorMode(Actor, { allowPrivateNetworks: true }),
    );

    assert.equal(exitCode, 0);
    assert.equal(state.pushed.length, 2);
    assert.ok(state.pushed.every((item) => item.status === 'completed' && item.billable === true));
    assert.equal(state.chargeAttempts.length, 2);
    assert.equal(state.kv.AUDIT_SUMMARY.billable, 2);
    assert.equal(state.kv.AUDIT_SUMMARY.urlAuditedCharges, 1);
    assert.equal(state.kv.AUDIT_SUMMARY.chargeFailures, 1);
    assert.equal(warnings.length, 2);
    assert.ok(warnings.some((warning) => /event not configured/.test(warning)));
    assert.ok(warnings.some((warning) => /1 url-audited charge\(s\) failed/.test(warning)));
    assert.ok(state.calls.includes('exit'));
    assert.equal(state.failures.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Local CLI fallback tests
// ---------------------------------------------------------------------------

test('local CLI writes audit-results.json from --urls and --input', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-readiness-cli-'));
  try {
    await withServer(buildSiteHandler(), async (server) => {
      const firstOutput = path.join(tempDir, 'nested', 'urls-results.json');
      let stdout = '';
      let stderr = '';
      const first = await runLocalCli(
        ['--urls', `${server.origin}/`, '--timeoutMs', '2000', '--output', firstOutput],
        {
          cwd: tempDir,
          allowPrivateNetworks: true,
          stdout: (text) => {
            stdout += text;
          },
          stderr: (text) => {
            stderr += text;
          },
        },
      );

      assert.equal(first.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.match(stdout, /A 100\/100 completed/);
      assert.match(stdout, /Saved 1 result\(s\)/);

      const firstResults = JSON.parse(await fs.readFile(firstOutput, 'utf8'));
      assert.ok(Array.isArray(firstResults));
      assert.equal(firstResults.length, 1);
      assert.equal(firstResults[0].status, 'completed');
      assert.equal(firstResults[0].score, 100);
      assert.equal(firstResults[0].grade, 'A');

      await fs.writeFile(
        path.join(tempDir, 'input.json'),
        JSON.stringify({ urls: [`${server.origin}/`], timeoutMs: 2000, maxConcurrency: 1 }),
        'utf8',
      );

      let stdout2 = '';
      let stderr2 = '';
      const second = await runLocalCli(['--input', 'input.json', '--output', 'audit-results.json'], {
        cwd: tempDir,
        allowPrivateNetworks: true,
        stdout: (text) => {
          stdout2 += text;
        },
        stderr: (text) => {
          stderr2 += text;
        },
      });

      assert.equal(second.exitCode, 0, stderr2);
      assert.equal(stderr2, '');
      assert.match(stdout2, /1 completed/);

      const secondResults = JSON.parse(await fs.readFile(path.join(tempDir, 'audit-results.json'), 'utf8'));
      assert.equal(secondResults.length, 1);
      assert.equal(secondResults[0].score, 100);
      assert.equal(secondResults[0].details.files.llmsTxt.found, true);
      assert.equal(secondResults[0].recommendations.length, 0);
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('local CLI reports missing input with a helpful error and exit code 1', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-readiness-empty-'));
  try {
    let stdout = '';
    let stderr = '';
    const result = await runLocalCli([], {
      cwd: tempDir,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });

    assert.equal(result.exitCode, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /No input provided/);
    assert.match(stderr, /Usage:/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
