# Website llms.txt, GEO & Agentic Web Readiness Auditor

**Find out whether AI assistants and autonomous agents can discover, understand, and cite a website. Audit up to 500 URLs in one run and get a 0-100 AI & Agent Readiness Scorecard, an A-F grade, 34 itemized checks, and prioritized fixes with copy-paste examples.**

Built for the 2026 AI-SEO, Generative Engine Optimization (GEO), and agent-readiness wave. Every SaaS, e-commerce brand, publisher, and SEO agency now needs to know: does this site have `llms.txt`? Does `robots.txt` let GPTBot, ClaudeBot, and PerplexityBot in? Is there an agent manifest, a valid sitemap, schema.org JSON-LD, complete Open Graph metadata, a clean heading outline, and enough server-rendered text for a model to understand the page?

Checking that manually across 100 or 500 domains is slow and inconsistent. **Website llms.txt, GEO & Agentic Web Readiness Auditor** turns the whole checklist into one structured dataset you can sort, score, compare with competitors, and hand to developers or clients.

## The pain this Actor solves

- **AI visibility is becoming a buying criterion.** Buyers ask ChatGPT, Perplexity, Claude, and Google AI surfaces for recommendations. If your site blocks their crawlers, hides content behind JavaScript, or gives them no clean machine-readable summary, you are invisible in the answers that matter.
- **llms.txt and agent manifests are new and inconsistently implemented.** Teams need a repeatable checker for `/llms.txt`, `/llms-full.txt`, `/.well-known/agent.json`, and `/agent-manifest.json` - not a one-off blog checklist.
- **A single robots.txt mistake can cut you off from AI crawlers.** `User-agent: *` + `Disallow: /`, or a 5xx response on `/robots.txt`, can silently block GPTBot, ClaudeBot, PerplexityBot, and other agents.
- **GEO audits do not scale by hand.** Agencies managing dozens of client sites and brands tracking competitors need a batch scorecard, consistent grades, and developer-ready fixes they can send as a deliverable.
- **PPE makes it cheap to try.** You pay a small per-run fee plus pennies per completed URL. Invalid, blocked, unreachable, and timed-out URLs are not charged.

## What you get

- **Batch auditing:** 1-500 public HTTP(S) URLs per run, processed through a bounded concurrent queue (1-20 workers).
- **34 pass/partial/fail checks across 8 weighted categories**, totaling 100 points.
- **Straightforward grades:** A (90-100), B (80-89), C (70-79), D (60-69), F (0-59).
- **Actionable recommendations:** every failed or partial check produces a prioritized fix with severity, recoverable points, and a concrete example (`robots.txt` group, JSON-LD block, meta tag, `llms.txt` starter, and more).
- **Structured diagnostics:** every record includes per-check messages, score breakdown, HTML metadata, JSON-LD types, heading outline, semantic HTML counts, visible word count, text-to-HTML ratio, robot-by-robot access decisions, and discovered metadata files.
- **MCP-ready:** run it from the Apify MCP Server and let an AI assistant audit sites on demand.
- **Compliant by design:** public read-only `GET` requests only. No logins, cookies, CAPTCHA bypass, browser automation, or link crawling.

## Popular use cases

- **SEO and GEO agencies:** run a 100- or 500-domain prospect list through the `llms.txt` checker and GEO audit, then send clients the graded scorecard and top fixes.
- **SaaS and developer-tool launches:** verify AI crawler access, agent manifests, JSON-LD, and metadata before a launch or docs migration.
- **Competitor benchmarking:** compare your AI search readiness score with rival domains and track gaps in `robots.txt` policy or structured data.
- **AI crawler policy QA:** catch accidental `Disallow: /` rules or broken `robots.txt` responses that block GPTBot, ClaudeBot, PerplexityBot, and answer-engine crawlers.
- **MCP workflows:** let an AI assistant audit a list of URLs on request and return prioritized implementation tickets.

## What it checks

Each URL's homepage is fetched first. All standard metadata files are then resolved against the **final origin** after redirects (for example, `https://example.com` redirecting to `https://www.example.com` is audited at `https://www.example.com`). The requested homepage URL and its final URL are both recorded.

| Category | Points | Checks |
| --- | ---: | --- |
| AI discovery files | 24 | `/llms.txt` (12; 8 if the file exists without a top-level Markdown H1), `/llms-full.txt` (4), agent manifest at `/.well-known/agent.json` or `/agent-manifest.json` (4), XML sitemap (4). |
| AI crawler access (optional) | 28 | `/robots.txt` present and valid (4), GPTBot (6), ClaudeBot (6), PerplexityBot (6), OAI-SearchBot (4), Google-Extended (1), CCBot (1). |
| Structured data (JSON-LD) | 12 | Valid JSON-LD with a schema.org `@context` (6; 3 if parseable without schema.org context), recognized schema.org `@type` values (6). |
| Open Graph metadata | 8 | `og:title` (2), `og:description` (2), `og:image` (2), `og:url` (1), `og:type` (1). |
| Core SEO metadata | 8 | `<title>` (2; 1 if outside 10-65 characters), meta description (2; 1 if outside 50-160 characters), canonical URL (1), viewport meta (1), `<html lang>` (1), indexable meta robots (1; `noindex` or `none` fails). |
| Heading hierarchy | 6 | Exactly one `<h1>` (3; 1 if multiple), at least one `<h2>` (2), no skipped heading levels (1). |
| Semantic HTML | 6 | `<main>` (2), `<article>` (1), `<header>` (1), `<nav>` (1), `<footer>` (1). |
| Content depth & text-to-HTML ratio | 8 | Visible text word count (4: 300+ full, 150+ half, 50+ quarter) and visible-text-to-HTML length ratio (4: 10%+ full, 5%+ half, 2%+ quarter). |
| **Total** | **100** | **34 checks** |

### How `robots.txt` access is evaluated

- The homepage URL path and query string are evaluated against each crawler product token (`GPTBot`, `ClaudeBot`, `PerplexityBot`, `OAI-SearchBot`, `Google-Extended`, `CCBot`).
- A group naming the crawler overrides `User-agent: *`. If multiple groups name the same crawler, their rules are combined.
- Within the matching groups, the longest matching rule wins. When an `Allow` and a `Disallow` rule match with equal specificity, `Allow` wins (`Allow: /$` style anchors and `*` wildcards are supported).
- A missing `robots.txt` (HTTP 4xx) means crawlers are allowed by default. The six bot checks still pass, but the 4-point "robots.txt present" check fails and a low-severity recommendation is added.
- A 5xx, 408, or 429 response on `robots.txt`, or a network failure, means access cannot be confirmed: the robots check and all six bot checks fail, because crawlers may treat the site as temporarily disallowed.
- An HTML page returned for `robots.txt` is not treated as a valid policy. Bots fall back to allow-all for scoring, while the robots check fails and recommends serving `text/plain`.

### How files are validated

- **`llms.txt` / `llms-full.txt`:** HTTP 200, non-empty UTF-8 text, and not an HTML document (markdown served with a text content type is accepted). For `llms.txt`, a top-level `# Heading`, blockquote summary, and Markdown link count are reported.
- **Agent manifest:** either `/.well-known/agent.json` (preferred when both are valid) or `/agent-manifest.json` returning HTTP 200, valid JSON, and a non-empty object. Top-level keys are listed.
- **Sitemap:** `/sitemap.xml` must be XML containing `<urlset>` or `<sitemapindex>` and at least one `<loc>` entry. If `/sitemap.xml` is not valid, up to two `Sitemap:` URLs declared in `robots.txt` are tried as a fallback (each through the same SSRF guard).
- **JSON-LD:** every `<script type="application/ld+json">` block is parsed. The record reports valid blocks, schema.org-context blocks, invalid blocks, all discovered `@type` values, and which types are recognized.

### When `checkAiBots` is `false`

The crawler-access category is skipped entirely: `/robots.txt` is not requested, the 7 crawler checks are marked `skipped` with 0 available points, and the remaining **72 points are rescaled to a 0-100 score**. The record exposes this transparently:

- `rawScore`: points earned out of the enabled checks.
- `maxPossibleScore`: `72` (or `100` when `checkAiBots` is `true`).
- `score`: `round(rawScore / maxPossibleScore * 100)`.
- `scoreBreakdown.ai_crawler_access`: `maxScore: 0`, `percentage: null`, `skipped: true`.

## Input

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `urls` | array of strings | required | 1-500 public `http://` or `https://` URLs. Private/internal hosts and embedded credentials are rejected. |
| `maxConcurrency` | integer | `5` | URLs audited in parallel, 1-20. Metadata requests for one URL run in parallel regardless. |
| `timeoutMs` | integer | `10000` | Per-request timeout in milliseconds, including redirects and body reading. Console range: 1000-60000; the engine clamps to 250-60000 for local testing. |
| `checkAiBots` | boolean | `true` | Fetch `robots.txt` and score the six AI crawlers and the 28-point access category. Set to `false` to skip and rescale to 72 available points. |
| `includeRecommendations` | boolean | `true` | Add prioritized fixes to each record. Set to `false` for leaner records. |

```json
{
  "urls": [
    "https://example.com",
    "https://www.openai.com"
  ],
  "maxConcurrency": 5,
  "timeoutMs": 10000,
  "checkAiBots": true,
  "includeRecommendations": true
}
```

Input notes:

- Duplicate URLs are audited as separate entries and preserve input order in the output.
- For a large backlog, split URLs into runs of 500 or fewer.
- If a URL's homepage redirects, metadata files are checked at the redirect target's origin.
- Use JSON input (not comma-separated CLI lists) for URLs whose query string contains a comma.

## Output

On Apify, each input URL produces **one dataset item** in the default dataset, in the same order as the input. The dataset's "AI & Agent Readiness Scorecard" view shows `url`, `finalUrl`, `score`, `grade`, `status`, `httpStatus`, `responseTimeMs`, and `auditedAt`.

Locally, the same records are written as a JSON array to `audit-results.json` (or the path passed to `--output`).

### Status and billing behavior

| `status` | Meaning | `billable` | Notes |
| --- | --- | --- | --- |
| `completed` | The homepage returned any HTTP response and the audit ran. | `true` | Includes homepage HTTP 4xx/5xx responses, which are audited and diagnosed. HTTP status is in `httpStatus`. |
| `rejected` | URL failed validation: malformed URL, non-HTTP(S) scheme, embedded credentials, localhost/internal/single-label host, or private/reserved IP literal. | `false` | No HTTP request is sent. `error.code` gives the reason. |
| `error` | Homepage could not be fetched because of DNS, TLS, network, redirect, or SSRF-blocking errors (including a redirect or DNS answer pointing to a private address). | `false` | `error.code` is one of `DNS_ERROR`, `TLS_ERROR`, `NETWORK_ERROR`, `TOO_MANY_REDIRECTS`, `INVALID_REDIRECT`, `BLOCKED_PRIVATE_ADDRESS`, `BLOCKED_HOSTNAME`, or `UNSUPPORTED_PROTOCOL`. |
| `timeout` | The homepage did not complete within `timeoutMs`. | `false` | `error.code` is `TIMEOUT`. |

Whole-run input errors (`AuditInputError`) are not dataset records: `MISSING_URLS`, `TOO_MANY_URLS` (more than 500), and `INVALID_INPUT`. On Apify the run fails with a clear message; locally the CLI prints the error and exits with code 1.

### Top-level fields

| Field | Type | Description |
| --- | --- | --- |
| `url` | string | Input URL, trimmed. |
| `finalUrl` | string or null | Final homepage URL after redirects; null when not completed. |
| `origin` | string or null | Final origin used for metadata endpoints. |
| `auditedAt` | ISO 8601 string | Time the audit started. |
| `status` | string | `completed`, `rejected`, `error`, or `timeout`. |
| `billable` | boolean | `true` only for `completed`; the Actor charges `url-audited` only when this is `true`. |
| `httpStatus` | number or null | Homepage HTTP status code. |
| `responseTimeMs` | number | Homepage request duration (including redirects and body read) or time until failure. |
| `score` | number | 0-100 integer, rescaled when `checkAiBots` is `false`. |
| `rawScore` | number | Points earned out of `maxPossibleScore`. |
| `maxPossibleScore` | number | 100, or 72 when `checkAiBots` is `false`. |
| `grade` | string | `A`, `B`, `C`, `D`, or `F`. |
| `scoreBreakdown` | object | Per-category `{ label, score, maxScore, percentage }` plus `skipped: true` for a skipped crawler category. |
| `checks` | array | 34 check objects (0 for failed/rejected records): `{ id, category, label, status, points, maxPoints, message }` with `status` of `pass`, `partial`, `fail`, or `skipped`. |
| `summary` | object | `{ passed, partial, failed, skipped, totalChecks }`. |
| `details` | object | Detailed diagnostics: `homepage`, `html`, `robots`, and `files` (`llmsTxt`, `llmsFullTxt`, `agentManifest`, `sitemapXml`). Null on failed/rejected records. |
| `recommendations` | array | Prioritized fixes for non-passing checks: `{ id, category, severity, priority, impactPoints, title, action, example? }`, sorted by severity then recoverable points. Empty for passing audited records or when `includeRecommendations` is `false`. |
| `error` | object or null | `{ code, message }` for non-completed records; `null` otherwise. |
| `engineVersion` | string | Audit criteria version (`1.0.0`). |

### Sample result

Complete record for `https://www.acme-analytics.com/`, a site with everything in place except `/llms.txt` (score 88, grade B, one high-severity fix worth 12 points). Formatting is compact for readability; every check and diagnostic is included.

```json
{
  "url": "https://www.acme-analytics.com/",
  "finalUrl": "https://www.acme-analytics.com/",
  "origin": "https://www.acme-analytics.com",
  "auditedAt": "2026-12-28T16:27:46.847Z",
  "status": "completed",
  "billable": true,
  "httpStatus": 200,
  "responseTimeMs": 12,
  "score": 88,
  "rawScore": 88,
  "maxPossibleScore": 100,
  "grade": "B",
  "scoreBreakdown": {
    "ai_discovery": {"label":"AI discovery files","score":12,"maxScore":24,"percentage":50},
    "ai_crawler_access": {"label":"AI crawler access","score":28,"maxScore":28,"percentage":100},
    "structured_data": {"label":"Structured data (JSON-LD)","score":12,"maxScore":12,"percentage":100},
    "open_graph": {"label":"Open Graph metadata","score":8,"maxScore":8,"percentage":100},
    "core_meta": {"label":"Core SEO metadata","score":8,"maxScore":8,"percentage":100},
    "headings": {"label":"Heading hierarchy","score":6,"maxScore":6,"percentage":100},
    "semantic_html": {"label":"Semantic HTML","score":6,"maxScore":6,"percentage":100},
    "content_signal": {"label":"Content depth & text-to-HTML ratio","score":8,"maxScore":8,"percentage":100}
  },
  "checks": [
    {"id":"llms-txt","category":"ai_discovery","label":"/llms.txt","status":"fail","points":0,"maxPoints":12,"message":"No usable /llms.txt at https://www.acme-analytics.com/llms.txt. No file found (HTTP 404)."},
    {"id":"llms-full-txt","category":"ai_discovery","label":"/llms-full.txt","status":"pass","points":4,"maxPoints":4,"message":"Found https://www.acme-analytics.com/llms-full.txt (96 bytes, 0 Markdown links)."},
    {"id":"agent-manifest","category":"ai_discovery","label":"Agent manifest","status":"pass","points":4,"maxPoints":4,"message":"Found a valid agent manifest at https://www.acme-analytics.com/.well-known/agent.json (well-known URI; keys: name, description, url, capabilities)."},
    {"id":"sitemap-xml","category":"ai_discovery","label":"XML sitemap","status":"pass","points":4,"maxPoints":4,"message":"Found a valid urlset with 2 <loc> entries at https://www.acme-analytics.com/sitemap.xml (source: /sitemap.xml)."},
    {"id":"robots-txt","category":"ai_crawler_access","label":"/robots.txt","status":"pass","points":4,"maxPoints":4,"message":"Found https://www.acme-analytics.com/robots.txt (HTTP 200) with 7 user-agent group(s)."},
    {"id":"ai-bot-gptbot","category":"ai_crawler_access","label":"GPTBot access","status":"pass","points":6,"maxPoints":6,"message":"GPTBot is allowed for / by \"Allow: /\" (specific group)."},
    {"id":"ai-bot-claudebot","category":"ai_crawler_access","label":"ClaudeBot access","status":"pass","points":6,"maxPoints":6,"message":"ClaudeBot is allowed for / by \"Allow: /\" (specific group)."},
    {"id":"ai-bot-perplexitybot","category":"ai_crawler_access","label":"PerplexityBot access","status":"pass","points":6,"maxPoints":6,"message":"PerplexityBot is allowed for / by \"Allow: /\" (specific group)."},
    {"id":"ai-bot-oai-searchbot","category":"ai_crawler_access","label":"OAI-SearchBot access","status":"pass","points":4,"maxPoints":4,"message":"OAI-SearchBot is allowed for / by \"Allow: /\" (specific group)."},
    {"id":"ai-bot-google-extended","category":"ai_crawler_access","label":"Google-Extended access","status":"pass","points":1,"maxPoints":1,"message":"Google-Extended is allowed for / by \"Allow: /\" (specific group)."},
    {"id":"ai-bot-ccbot","category":"ai_crawler_access","label":"CCBot access","status":"pass","points":1,"maxPoints":1,"message":"CCBot is allowed for / by \"Allow: /\" (specific group)."},
    {"id":"json-ld-schema-context","category":"structured_data","label":"JSON-LD with schema.org context","status":"pass","points":6,"maxPoints":6,"message":"Found 1 JSON-LD block(s) with a schema.org @context."},
    {"id":"json-ld-recognized-types","category":"structured_data","label":"Recognized schema.org types","status":"pass","points":6,"maxPoints":6,"message":"Recognized schema.org @type value(s): Organization, WebSite."},
    {"id":"og-title","category":"open_graph","label":"og:title","status":"pass","points":2,"maxPoints":2,"message":"og:title is present (\"Acme Analytics - Agent Readiness Field Guide\")."},
    {"id":"og-description","category":"open_graph","label":"og:description","status":"pass","points":2,"maxPoints":2,"message":"og:description is present (65 characters)."},
    {"id":"og-image","category":"open_graph","label":"og:image","status":"pass","points":2,"maxPoints":2,"message":"og:image is present (https://www.acme-analytics.com/og-image.png)."},
    {"id":"og-url","category":"open_graph","label":"og:url","status":"pass","points":1,"maxPoints":1,"message":"og:url is present (https://www.acme-analytics.com/)."},
    {"id":"og-type","category":"open_graph","label":"og:type","status":"pass","points":1,"maxPoints":1,"message":"og:type is present (\"website\")."},
    {"id":"meta-title","category":"core_meta","label":"<title>","status":"pass","points":2,"maxPoints":2,"message":"Title is present and well sized (44 characters)."},
    {"id":"meta-description","category":"core_meta","label":"Meta description","status":"pass","points":2,"maxPoints":2,"message":"Meta description is present and well sized (129 characters)."},
    {"id":"meta-canonical","category":"core_meta","label":"Canonical URL","status":"pass","points":1,"maxPoints":1,"message":"Canonical URL is declared (https://www.acme-analytics.com/)."},
    {"id":"meta-viewport","category":"core_meta","label":"Viewport meta","status":"pass","points":1,"maxPoints":1,"message":"Viewport meta tag is present (\"width=device-width, initial-scale=1\")."},
    {"id":"html-lang","category":"core_meta","label":"HTML lang attribute","status":"pass","points":1,"maxPoints":1,"message":"The <html> element declares lang=\"en\"."},
    {"id":"meta-robots-indexable","category":"core_meta","label":"Indexability (meta robots)","status":"pass","points":1,"maxPoints":1,"message":"Indexing is not blocked (meta robots: \"index, follow, max-image-preview:large\")."},
    {"id":"heading-single-h1","category":"headings","label":"Single <h1>","status":"pass","points":3,"maxPoints":3,"message":"Exactly one <h1> found (\"Agent Readiness Field Guide\")."},
    {"id":"heading-h2-structure","category":"headings","label":"Section headings (<h2>)","status":"pass","points":2,"maxPoints":2,"message":"Found 2 <h2> section heading(s)."},
    {"id":"heading-no-skipped-levels","category":"headings","label":"No skipped heading levels","status":"pass","points":1,"maxPoints":1,"message":"Heading levels descend without skipping a level."},
    {"id":"semantic-main","category":"semantic_html","label":"Main landmark (<main>)","status":"pass","points":2,"maxPoints":2,"message":"Found 1 <main> element(s)."},
    {"id":"semantic-article","category":"semantic_html","label":"Article element (<article>)","status":"pass","points":1,"maxPoints":1,"message":"Found 1 <article> element(s)."},
    {"id":"semantic-header","category":"semantic_html","label":"Header element (<header>)","status":"pass","points":1,"maxPoints":1,"message":"Found 1 <header> element(s)."},
    {"id":"semantic-nav","category":"semantic_html","label":"Navigation element (<nav>)","status":"pass","points":1,"maxPoints":1,"message":"Found 1 <nav> element(s)."},
    {"id":"semantic-footer","category":"semantic_html","label":"Footer element (<footer>)","status":"pass","points":1,"maxPoints":1,"message":"Found 1 <footer> element(s)."},
    {"id":"content-word-count","category":"content_signal","label":"Substantive visible copy","status":"pass","points":4,"maxPoints":4,"message":"Visible text contains 789 words (target: 300+)."},
    {"id":"text-to-html-ratio","category":"content_signal","label":"Text-to-HTML ratio","status":"pass","points":4,"maxPoints":4,"message":"Visible text is 77.8% of the HTML document (5548 text chars / 7133 HTML chars; target: 10%+)."}
  ],
  "summary": {"passed":33,"partial":0,"failed":1,"skipped":0,"totalChecks":34},
  "details": {
    "homepage": {"contentType":"text/html; charset=utf-8","bytes":7133,"truncated":false,"redirectCount":0},
    "html": {
      "htmlLength": 7133,
      "title": "Acme Analytics - Agent Readiness Field Guide",
      "titleLength": 44,
      "metaDescription": "Acme Analytics publishes practical guides on AI discoverability, structured data, and agent-ready web standards for modern teams.",
      "metaDescriptionLength": 129,
      "canonical": "https://www.acme-analytics.com/",
      "lang": "en",
      "viewport": "width=device-width, initial-scale=1",
      "robotsMeta": "index, follow, max-image-preview:large",
      "indexable": true,
      "og": {
        "title": "Acme Analytics - Agent Readiness Field Guide",
        "description": "Practical guides for AI discoverability and agent-ready websites.",
        "image": "https://www.acme-analytics.com/og-image.png",
        "url": "https://www.acme-analytics.com/",
        "type": "website"
      },
      "jsonLd": {"blocks":1,"validBlocks":1,"schemaOrgBlocks":1,"invalidBlocks":0,"types":["Organization","WebSite"],"recognizedTypes":["Organization","WebSite"]},
      "headings": {"count":4,"h1Count":1,"h2Count":2,"h1s":["Agent Readiness Field Guide"],"sequence":[1,2,3,2],"skippedLevels":[]},
      "semantic": {"main":1,"article":1,"header":1,"nav":1,"footer":1,"section":2},
      "content": {"wordCount":789,"textLength":5548,"htmlLength":7133,"textToHtmlRatio":0.7778}
    },
    "robots": {
      "checked": true,
      "found": true,
      "state": "found",
      "url": "https://www.acme-analytics.com/robots.txt",
      "httpStatus": 200,
      "contentType": "text/plain; charset=utf-8",
      "bytes": 267,
      "groupCount": 7,
      "evaluatedPath": "/",
      "sitemaps": ["https://www.acme-analytics.com/sitemap.xml"],
      "bots": [
        {"id":"gptbot","userAgent":"GPTBot","label":"OpenAI training crawler","core":true,"weight":6,"allowed":true,"source":"specific","matchedRule":"Allow: /"},
        {"id":"claudebot","userAgent":"ClaudeBot","label":"Anthropic crawler","core":true,"weight":6,"allowed":true,"source":"specific","matchedRule":"Allow: /"},
        {"id":"perplexitybot","userAgent":"PerplexityBot","label":"Perplexity search crawler","core":true,"weight":6,"allowed":true,"source":"specific","matchedRule":"Allow: /"},
        {"id":"oai-searchbot","userAgent":"OAI-SearchBot","label":"OpenAI search crawler","core":false,"weight":4,"allowed":true,"source":"specific","matchedRule":"Allow: /"},
        {"id":"google-extended","userAgent":"Google-Extended","label":"Google AI training control","core":false,"weight":1,"allowed":true,"source":"specific","matchedRule":"Allow: /"},
        {"id":"ccbot","userAgent":"CCBot","label":"Common Crawl crawler","core":false,"weight":1,"allowed":true,"source":"specific","matchedRule":"Allow: /"}
      ],
      "errorCode": null
    },
    "files": {
      "llmsTxt": {
        "found": false,
        "url": "https://www.acme-analytics.com/llms.txt",
        "state": "missing",
        "httpStatus": 404,
        "contentType": "text/html; charset=utf-8",
        "bytes": 50,
        "errorCode": null,
        "title": null,
        "hasH1": false,
        "linkCount": 0,
        "hasSummary": false
      },
      "llmsFullTxt": {
        "found": true,
        "url": "https://www.acme-analytics.com/llms-full.txt",
        "state": "valid",
        "httpStatus": 200,
        "contentType": "text/plain; charset=utf-8",
        "bytes": 96,
        "errorCode": null,
        "title": "Acme Analytics - Full Reference",
        "hasH1": true,
        "linkCount": 0
      },
      "agentManifest": {
        "found": true,
        "url": "https://www.acme-analytics.com/.well-known/agent.json",
        "source": "well-known",
        "state": "valid",
        "httpStatus": 200,
        "contentType": "application/json; charset=utf-8",
        "bytes": 112,
        "errorCode": null,
        "keys": ["name","description","url","capabilities"],
        "candidates": [
          {"path":"/.well-known/agent.json","found":true,"validJson":true,"state":"valid","httpStatus":200,"contentType":"application/json; charset=utf-8","bytes":112,"errorCode":null},
          {"path":"/agent-manifest.json","found":true,"validJson":true,"state":"valid","httpStatus":200,"contentType":"application/json; charset=utf-8","bytes":41,"errorCode":null}
        ]
      },
      "sitemapXml": {
        "found": true,
        "url": "https://www.acme-analytics.com/sitemap.xml",
        "state": "valid",
        "httpStatus": 200,
        "contentType": "application/xml; charset=utf-8",
        "bytes": 228,
        "errorCode": null,
        "kind": "urlset",
        "urlCount": 2,
        "source": "root",
        "fallbackTried": []
      }
    }
  },
  "recommendations": [
    {
      "id": "publish-llms-txt",
      "severity": "high",
      "title": "Publish /llms.txt",
      "action": "Create https://www.acme-analytics.com/llms.txt as UTF-8 Markdown with one H1, a blockquote summary, and links to your most important pages. Serve it with HTTP 200 and a text/plain or text/markdown content type.",
      "example": "# Acme Analytics - Agent Readiness Field Guide\n\n> One-sentence summary of what this site offers.\n\n## Key pages\n- [Home](https://www.acme-analytics.com/)\n- [Documentation](https://www.acme-analytics.com/docs)\n- [Pricing](https://www.acme-analytics.com/pricing)",
      "category": "ai_discovery",
      "impactPoints": 12,
      "priority": 1
    }
  ],
  "error": null,
  "engineVersion": "1.0.0"
}
```

## Pricing

This Actor is designed for **Apify Pay-Per-Event (PPE)** pricing. The repository ships a ready-to-use configuration in `.actor/pay_per_event.json`:

| Event | Price (USD) | Charged by | When |
| --- | ---: | --- | --- |
| `actor-start` | `$0.005` | Apify (automatically once per run) | When the Actor run starts. |
| `url-audited` | `$0.008` | Actor code (`Actor.charge({ eventName: 'url-audited' })`) | Once for each URL with `status: "completed"` after its record is pushed to the dataset. |

**Cost examples**

| URLs in a run | `actor-start` | `url-audited` | Total (all completed) |
| ---: | ---: | ---: | ---: |
| 1 | $0.005 | $0.008 | **$0.013** |
| 10 | $0.005 | $0.080 | **$0.085** |
| 100 | $0.005 | $0.800 | **$0.805** |
| 500 | $0.005 | $4.000 | **$4.005** |

**What is not charged**

- Invalid, credential-bearing, private, internal, or reserved URLs (`rejected`).
- Unreachable, DNS/TLS/network-failed, or SSRF-blocked redirects (`error`).
- Homepage timeouts (`timeout`).
- Any local CLI run (`node src/main.js ...`) - local mode never calls Apify billing.

**Pricing recommendation**

- **Launch price: $0.008 per audited URL + $0.005 actor start.** It is an impulse-priced audit for agencies and SEO teams while still paying meaningful revenue at 100-500 URL batches.
- **Volume/agency tier: $0.005 per audited URL.** Use this if you market the Actor as a high-volume monitoring or lead-generation tool and want the lowest friction for 500-URL runs.
- **Premium tier: up to $0.01 per audited URL.** Justified if you add white-label PDF reports, scheduled monitoring, or CRM exports on top of the scorecard.
- Keep `actor-start` small ($0.005-$0.01). Apify's Pay-Per-Event revenue share (80% of net revenue to the publisher under the PPE program) applies to usage. You can update prices in Apify Console under the Actor's monetization settings at any time. Do not rename the `url-audited` event unless you also update `src/main.js`.

## Use from the Apify MCP Server

Because the Actor runs on Apify, you can expose it as an MCP tool for Claude, Cursor, VS Code, or any MCP-capable agent. Authenticate with your Apify API token.

**Remote MCP configuration (HTTP transport)**

```json
{
  "mcpServers": {
    "apify-readiness": {
      "type": "http",
      "url": "https://mcp.apify.com?actors=<your-apify-username>/web-agent-readiness-auditor",
      "headers": {
        "Authorization": "Bearer <your-apify-token>"
      }
    }
  }
}
```

Replace `<your-apify-username>` and `<your-apify-token>` with your Apify values. If your MCP client uses different field names for remote HTTP servers, map the same URL and `Authorization` header to its schema.

**Prompt example**

> Use the `web-agent-readiness-auditor` tool to audit `https://example.com` and `https://www.openai.com` with `maxConcurrency: 5`, `timeoutMs: 10000`, `checkAiBots: true`, and `includeRecommendations: true`. Summarize the overall grade and the three lowest-scoring categories for each site, then list the highest-impact fix for each.

**If the Actor-specific tool is not listed:** use the MCP server's generic `call-actor` tool with actor `<your-apify-username>/web-agent-readiness-auditor` and the same input object, then read the dataset items with `get-actor-output` (tool names follow your current Apify MCP Server version - ask the client to list its tools).

Every MCP call starts a paid Actor run: `actor-start` once, plus `url-audited` for each completed URL.

### REST API equivalent

For small batches, the synchronous dataset endpoint returns records directly:

```bash
curl -X POST "https://api.apify.com/v2/acts/<your-apify-username>~web-agent-readiness-auditor/run-sync-get-dataset-items?token=<your-apify-token>" \
  -H "Content-Type: application/json" \
  -d '{"urls":["https://example.com"],"maxConcurrency":5,"timeoutMs":10000}'
```

For 500-URL batches or slow origins, start an asynchronous run with `POST https://api.apify.com/v2/acts/<your-apify-username>~web-agent-readiness-auditor/runs?token=<your-apify-token>` and read the default dataset when the run succeeds. The synchronous endpoint is subject to Apify's request timeout, so do not use it for large batches.

## Run locally (no Apify account or npm install required)

The audit engine has **zero runtime dependencies** beyond Node.js 22+ built-ins. The only package dependency is `apify` for cloud/SDK mode; it is loaded dynamically and is not needed for tests or local CLI runs.

```bash
# Syntax check and all 19 tests (local mock HTTP servers, no internet needed)
npm run check

# Audit public sites and write audit-results.json (requires internet access)
node src/main.js --urls https://example.com,https://www.openai.com

# Read input JSON and write a custom output file
node src/main.js --input input.json --output audit-results.json

# Optional flags
node src/main.js --urls https://example.com --maxConcurrency 3 --timeoutMs 15000
node src/main.js --urls https://example.com --no-checkAiBots --no-recommendations
```

`node src/main.js` with no arguments reads `./input.json` when it exists. If no input is found, it prints usage help and exits with code 1.

**Exit codes (local CLI):** `0` when at least one URL completed an audit and results were written (individual rejected/failed URLs are listed in the file); `1` for usage/input errors or when no URL completed. On Apify, the run succeeds as long as input is valid and records are pushed - failed URLs are reported as non-billable dataset records.

**CLI options**

| Option | Description |
| --- | --- |
| `-u, --urls <list>` | Comma- or whitespace-separated HTTP(S) URLs. Positional URL arguments are also accepted. |
| `-i, --input <file>` | Local JSON input file: an object with `urls` and optional settings, or a JSON array of URL strings. |
| `-o, --output <file>` | Output file path. Default: `audit-results.json`. Parent folders are created automatically. |
| `--maxConcurrency <n>` | 1-20, default 5. |
| `--timeoutMs <ms>` | 250-60000, default 10000. |
| `--checkAiBots[=true\|false]`, `--no-checkAiBots` | Enable or skip AI crawler checks. |
| `--includeRecommendations[=true\|false]`, `--no-recommendations` | Include or omit recommendations. |
| `--local`, `--actor` | Force local CLI mode or Apify SDK mode. Auto-detection uses Apify runtime environment variables and explicit CLI flags. |
| `-h, --help` | Print usage, options, and examples. |

**Apify SDK mode locally**

```bash
npm install          # installs the apify SDK listed in package.json
apify run            # or: node src/main.js --actor
```

SDK mode calls `Actor.init()`, `Actor.getInput()`, `Actor.pushData(result)` for every record, and `Actor.charge({ eventName: 'url-audited' })` once per completed audit. It also stores a run summary as `AUDIT_SUMMARY` in the default key-value store. `actor-start` is charged automatically by Apify, not by the Actor code. If a `url-audited` charge call fails (for example, because the event has not been configured yet), the completed audit is still pushed, a warning is logged, and the failure is counted as `chargeFailures` in `AUDIT_SUMMARY`; verify your PPE setup if that counter is non-zero.

**Project layout**

```text
.actor/
  actor.json            Actor metadata, input/dataset schema references, categories, run defaults
  input_schema.json     Apify Console form and validation for urls, maxConcurrency, timeoutMs, checkAiBots, includeRecommendations
  pay_per_event.json    PPE events: actor-start ($0.005) and url-audited ($0.008)
  dataset_schema.json   Dataset fields and the "AI & Agent Readiness Scorecard" table view
src/
  auditor.js            Core engine: SSRF guard, fetch queue, robots parser, HTML/file analysis, scoring, recommendations
  main.js               Apify SDK adapter + zero-dependency local CLI, dynamic `apify` import
test/
  auditor.test.mjs      19 end-to-end, adapter, and unit tests using local mock HTTP servers
Dockerfile              apify/actor-node:22 production image
package.json            Node 22+, ESM, `apify` dependency only, check/test scripts
```

The test suite covers: SSRF/private-address rejection, robots.txt parsing (specific groups, wildcard fallback, longest match, Allow ties, `$` anchors), input validation and private-network override protection, mode detection, a 100/A full-score site, a missing-`llms.txt` site (88/B), explicit and wildcard AI-crawler blocking (76/C), timeouts, concurrent batch ordering and rejected URLs, `checkAiBots=false` rescaling, `includeRecommendations=false`, legacy manifest / robots-declared sitemap / heading-less `llms.txt`, missing-file failures, the Apify SDK adapter with a fake `Actor` (ordered dataset pushes, per-completed-URL charging, charge-failure resilience), and the local CLI's JSON output.

## Compliance, privacy, and limitations

**What this Actor does**

- Sends read-only HTTP `GET` requests only to the submitted homepage URL and to standard metadata endpoints on its final origin: `/robots.txt`, `/llms.txt`, `/llms-full.txt`, `/agent-manifest.json`, `/.well-known/agent.json`, `/sitemap.xml`, and up to two sitemap URLs declared in `robots.txt` when `/sitemap.xml` is not valid.
- Uses an honest, descriptive `User-Agent` identifying the auditor.
- Caps response bodies: homepage 2 MB, metadata files 512 KB, `robots.txt` and sitemap files 1 MB. Larger responses are truncated and flagged in `details.homepage.truncated`.
- Caps redirects at 5 hops and applies one per-request timeout across DNS lookup, redirects, and body reading.

**What this Actor never does**

- No login, account creation, paywall bypass, CAPTCHA solving, or anti-bot circumvention.
- No headless browser, cookie jar, or stored session.
- No link crawling beyond the submitted URL and the standard same-origin metadata endpoints listed above (plus explicitly declared sitemap fallback URLs).
- No scanning of private networks. The SSRF guard allows only `http://` and `https://`, rejects embedded credentials, blocks localhost, cloud metadata hostnames, internal-only suffixes, single-label hostnames, and private/reserved IPv4 and IPv6 literals, resolves hostnames via DNS and rejects any non-public answer, and re-validates every redirect target (including DNS) before following it.
- Private-network access is impossible through Actor input or CLI flags. The `allowPrivateNetworks` option exists only as an internal trusted-code test hook for local mock servers.

**Limitations**

- HTML is parsed with dependency-free pattern matching, not a full browser DOM. JavaScript-rendered pages may show low visible word count or missing metadata even when a browser would see more content.
- One page is audited per URL (the submitted homepage). Other pages are not crawled; the sitemap is validated but not traversed.
- `robots.txt` is a voluntary crawling convention, and `llms.txt` / agent manifests are emerging conventions. A high score means the audited technical signals are present; it does not guarantee citation, ranking, or inclusion in any AI product.
- Scores are produced by deterministic rules in `engineVersion` `1.0.0`; `robots.txt` and AI crawler policies change frequently, so re-audit after site changes.
- DNS rebinding cannot be fully eliminated by preflight resolution alone; the guard is a strong application-level baseline, not a substitute for network-level egress controls in self-hosted deployments.
- This is a technical audit, not legal advice.

## FAQ

**What is `llms.txt` and why does it matter for AI SEO?**
`llms.txt` is a proposed Markdown file at a site's root that gives large language models a concise, curated map of the site's most important pages and facts. This Actor checks whether `/llms.txt` exists, validates that it is usable UTF-8 text, and gives full credit when it starts with a top-level H1. It also checks the expanded `/llms-full.txt` companion file.

**How is the GEO / agent-readiness score calculated?**
Thirty-four checks are grouped into eight categories: AI discovery files (24), optional AI crawler access (28), JSON-LD structured data (12), Open Graph (8), core SEO metadata (8), heading hierarchy (6), semantic HTML (6), and content depth / text-to-HTML ratio (8). Scores are 90+ A, 80-89 B, 70-79 C, 60-69 D, below 60 F. If `checkAiBots` is disabled, the remaining 72 points are rescaled to 100.

**Will blocking GPTBot, ClaudeBot, or PerplexityBot lower my score?**
Yes. Those three core crawlers are worth 6 points each, OAI-SearchBot is worth 4, Google-Extended and CCBot are worth 1 each, and `/robots.txt` itself is worth 4. A site with otherwise perfect signals that blocks all six crawlers scores 76 (grade C). The recommendation list names every blocked bot and shows a ready-to-use `User-agent` group that overrides `User-agent: *`.

**Does a missing `robots.txt` mean my bots are blocked?**
No. Crawlers treat a 4xx `robots.txt` as "allow all," so the six AI bot checks pass. You still lose the 4-point robots-presence check and get a low-severity recommendation to publish an explicit policy. A 5xx/408/429 or network failure is different: crawlers may treat it as a temporary full disallow, so those checks fail.

**Does the Actor charge for failed or timed-out URLs?**
No. `url-audited` is charged only for records with `status: "completed"` and `billable: true`, after the record has been pushed to the dataset. Rejected, unreachable, SSRF-blocked, and timed-out URLs are non-billable. `actor-start` is charged once per run by Apify.

**Can I audit competitor websites or my whole client portfolio?**
Yes, as long as the URLs are public HTTP(S) pages and you comply with applicable laws and the target sites' terms. The Actor sends only a small number of read-only requests per URL and never accesses authenticated areas.

**Can I use it with MCP or the Apify API?**
Yes. Expose it through the Apify MCP Server (see the MCP section) or call the Apify REST API. Each call uses the same input schema and writes the same dataset records.

**Why is `llms.txt` present but scored 8/12?**
The file was found and is usable, but it has no top-level Markdown H1 (`# Title`). Adding a single H1 recovers 4 points. The recommendation `add-llms-txt-heading` includes a starter template.

## 中文上线发布 5 步指南

以下是开发者把本工程发布为 Apify Store 付费 Actor 的完整流程。工程已包含 `.actor/actor.json`、输入/输出 Schema、PPE 定价文件、Dockerfile 和测试，无需再改代码即可上线。

### 第 1 步：本地验收与安装 Apify CLI

```powershell
# 进入本项目根目录（即包含 package.json 和 .actor 文件夹的目录）
cd web-agent-readiness-auditor

# 不需要 npm install：零依赖本地 CLI 与 19 个测试直接用 Node 22+ 运行
node --version
node --test test/auditor.test.mjs
npm run check

# 安装 Apify CLI，并安装 Actor 依赖（apify SDK 用于云端运行和 apify run）
npm install
npm install -g apify-cli
apify --version
```

确认 `npm run check` 中语法检查和 19 个测试全部通过。建议先在本地用 `node src/main.js --urls https://example.com --output audit-results.json` 跑一次真实网站，检查 `audit-results.json` 是否符合预期。

### 第 2 步：`apify login` 登录并 `apify push` 推送 Actor

```powershell
apify login
# 按提示在浏览器完成 Apify 账号授权（或使用 APIFY_TOKEN 环境变量）

apify push
```

首次推送时，CLI 会读取 `.actor/actor.json` 中的名称 `web-agent-readiness-auditor` 并提示在账号下创建 Actor；按提示确认即可。若账号下已有同名 Actor，CLI 会直接更新版本并重新构建 Docker 镜像。

推送完成后，到 Apify Console 打开该 Actor：

- 确认 Build 成功（基于 `apify/actor-node:22`，`npm install --omit=dev` 只安装 `apify` SDK）。
- 用输入表单提交 2-3 个公开网址试跑，确认默认 Dataset 中出现记录，且 "AI & Agent Readiness Scorecard" 视图可以正常排序查看。
- 如果构建或运行失败，查看 Console 的 Build log / Run log 定位问题。

> Actor 名称在你的 Apify 账号命名空间下必须唯一。若提示已存在，可修改 `.actor/actor.json` 的 `name` 与 README/命令中的 `web-agent-readiness-auditor` 为带后缀的名称（例如 `web-agent-readiness-auditor-pro`），并同步修改第 3、5 步中的 Actor 标识。

### 第 3 步：设置并核对 PPE 按事件收费

工程已在 `.actor/pay_per_event.json` 中写好标准 PPE 配置：

| 事件名 | 建议价格 | 收费方 | 说明 |
| --- | ---: | --- | --- |
| `actor-start` | `$0.005` | Apify 自动 | 每次运行启动时收一次 |
| `url-audited` | `$0.008` | Actor 代码调用 `Actor.charge` | 仅对 `status: "completed"` 且已成功写入 Dataset 的 URL 收一次；无效、私有、超时、不可达 URL 不收费 |

操作步骤：

1. `apify push` 后先到 Console 的 **Actor → Monetization / Publication settings → Pay per event** 检查事件是否已从 `.actor/pay_per_event.json` 同步。不同 CLI 版本可能不会自动应用定价；若没有同步，按上表手动添加 `actor-start` 和 `url-audited` 两个事件及价格。
2. 确认 Actor 代码中只对 `url-audited` 调用 `Actor.charge({ eventName: 'url-audited' })`（见 `src/main.js`），`actor-start` 由 Apify 自动计费，不要重复手动收费。
3. 用 3 个 URL 跑一次测试运行，在运行详情的 Usage / Charges 中核对：`actor-start` 1 次 + 已完成 URL 数量对应的 `url-audited` 次数；超时或无效 URL 不应产生 `url-audited`。
4. 想调整价格时直接修改 Console 中的事件价格（或改 `.actor/pay_per_event.json` 后再次 push），不要修改事件名 `url-audited`，否则需同步改代码。发布前确认账号满足 Apify 付费 Actor 的结算与审核要求。

### 第 4 步：完善 Store 页面并提交审核

1. 在 Apify Console 进入该 Actor 的 **Publication / Store listing** 页面。
2. 标题建议使用：`AI & Agent Readiness Auditor: llms.txt, GEO & Agent Web`。
3. 描述直接使用 `.actor/actor.json` 中的简介，或从 README 开头提炼 2-3 句卖点：1-500 URL 批量检测、`llms.txt`/agent manifest/AI 爬虫/JSON-LD/OpenGraph/语义化 HTML/正文信噪比、0-100 分与 A-F 等级、逐项可执行建议、PPE 按完成 URL 计费。
4. 分类选择 **AI、SEO、Developer tools**（与 `.actor/actor.json` 一致）；本 README 已包含英文商店详情页与中文上线指南，可直接作为 Store README 使用；可补充图标和 2-3 张真实运行截图提高转化（工程未包含图片素材）。
5. 在 **Monetization** 中确认定价模型为 **Pay per event**，价格与第 3 步一致；检查无待填的必填字段后，点击 **Publish / Submit for review** 提交 Apify Store 审核。审核进度与结果以 Apify 的通知为准。

### 第 5 步：上线验收、MCP 联调与持续迭代

1. **线上冒烟测试**：发布后在 Apify Store 用 2-3 个真实网站运行 Actor，确认 Dataset 记录、评分、建议和扣费事件正常；再分别测试一个缺少 `llms.txt` 的站点和一个在 `robots.txt` 中屏蔽 AI 爬虫的站点，确认分数与建议符合预期。
2. **MCP 联调**：将 `https://mcp.apify.com?actors=<你的 Apify 用户名>/web-agent-readiness-auditor` 配置到 MCP 客户端（Authorization: Bearer 你的 APIFY_TOKEN），让 AI 助手调用并读取评分结果，验证按次计费正常。
3. **版本迭代**：修改规则或文案后更新 `package.json` 与 `.actor/actor.json` 的版本号，先跑 `npm run check`，再 `apify push`；若新增计费事件，同步更新 `.actor/pay_per_event.json` 和 Console。
4. **运营增长**：把典型客户案例（例如“某站因 `robots.txt` 屏蔽 GPTBot 丢 24 分”）写成短内容发布到 SEO/GEO 社区，或在 README 的 FAQ 中持续补充用户问题，提升搜索曝光和转化。
5. **关注指标**：在 Apify Console 查看运行次数、完成 URL 数、平均分、失败原因分布和收入；根据用量调整 `url-audited` 价格或推出批量/代运营套餐。

## License and attribution

Released under the MIT License (see `LICENSE`). You may use, modify, and publish this Actor commercially on Apify Store. It uses only Node.js built-ins at runtime and the official `apify` SDK (installed only for Apify cloud/SDK mode). `llms.txt`, schema.org, Open Graph, robots.txt, and agent manifest conventions are referenced descriptively; all trademarks belong to their respective owners.
