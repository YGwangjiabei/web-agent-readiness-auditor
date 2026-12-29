/**
 * Entry point for web-agent-readiness-auditor.
 *
 * Two execution modes share the same engine:
 *   - Apify SDK mode: Actor.init/getInput/pushData/charge/exit. Used on the
 *     Apify platform and by `apify run`, when the `apify` package is installed.
 *   - Local CLI mode: zero-dependency fallback that reads --urls or a JSON file
 *     and writes audit-results.json. It works with only Node.js 22+.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditInputError, ENGINE_VERSION, normalizeInput, runAuditBatch } from './auditor.js';

export const DEFAULT_OUTPUT = 'audit-results.json';

export const HELP_TEXT = `web-agent-readiness-auditor ${ENGINE_VERSION} - llms.txt, GEO & Agentic Web Readiness Auditor

Usage:
  node src/main.js --urls <url> [<url> ...] [options]
  node src/main.js --input <input.json> [options]
  node src/main.js [options]                  Reads ./input.json when present
  node src/main.js --actor                    Forces Apify SDK mode (requires npm install)

Options:
  -u, --urls <list>               Comma- or whitespace-separated HTTP(S) URLs
  -i, --input <file>              Local JSON input file ({ "urls": [...] })
  -o, --output <file>             Output file (default: audit-results.json)
      --maxConcurrency <n>        URLs audited in parallel, 1-20 (default: 5)
      --timeoutMs <ms>            Per-request timeout, 250-60000 (default: 10000)
      --checkAiBots[=bool]        Evaluate robots.txt AI crawler access (default: true)
      --no-checkAiBots            Skip the optional 28-point crawler-access category
      --includeRecommendations[=bool]  Include prioritized fixes (default: true)
      --no-recommendations        Leave recommendations arrays empty
      --local                     Force local CLI mode
      --actor                     Force Apify SDK mode
  -h, --help                      Show this help

Examples:
  node src/main.js --urls https://example.com,https://openai.com
  node src/main.js --input input.json --output audit-results.json --maxConcurrency 8
  node src/main.js --urls https://example.com --no-checkAiBots --no-recommendations

Input JSON example:
  {
    "urls": ["https://example.com", "https://www.apify.com"],
    "maxConcurrency": 5,
    "timeoutMs": 10000,
    "checkAiBots": true,
    "includeRecommendations": true
  }

Output: a JSON array of audit result records (one per input URL), written to the
output file. On Apify, each record is pushed to the default dataset instead, and
completed audits are charged as "url-audited" pay-per-event charges.
`;

/** Error for CLI usage, input-file, or output-file problems. */
export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

export class CliUsageError extends CliError {
  constructor(message) {
    super(message);
    this.name = 'CliUsageError';
  }
}

function parseBooleanFlag(option, rawValue) {
  const lower = String(rawValue).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(lower)) return true;
  if (['false', '0', 'no', 'off'].includes(lower)) return false;
  throw new CliUsageError(`${option} expects true or false (received "${rawValue}").`);
}

function splitUrlArgument(value) {
  return String(value)
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseIntegerOption(option, rawValue, min, max) {
  const trimmed = String(rawValue).trim();
  const number = Number(trimmed);
  if (!trimmed || !Number.isInteger(number) || number < min || number > max) {
    throw new CliUsageError(`${option} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

/**
 * Parse local CLI arguments. Long options accept both "--opt value" and
 * "--opt=value". Positional arguments are treated as URLs.
 */
export function parseCliArgs(argv = []) {
  const parsed = {
    mode: 'auto',
    help: false,
    inputPath: null,
    outputPath: DEFAULT_OUTPUT,
    urls: [],
    overrides: {},
  };

  let index = 0;
  while (index < argv.length) {
    const token = String(argv[index]);

    if (token === '--') {
      for (const rest of argv.slice(index + 1)) {
        if (String(rest).trim()) parsed.urls.push(String(rest).trim());
      }
      break;
    }

    let name = token;
    let inlineValue = null;
    if (token.startsWith('--') && token.includes('=')) {
      const equalsIndex = token.indexOf('=');
      name = token.slice(0, equalsIndex);
      inlineValue = token.slice(equalsIndex + 1);
    }

    const readValue = () => {
      if (inlineValue !== null) return inlineValue;
      const next = argv[index + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw new CliUsageError(`Option ${name} requires a value.`);
      }
      index += 1;
      return String(next);
    };

    const rejectInlineValue = () => {
      if (inlineValue !== null) throw new CliUsageError(`Option ${name} does not take a value.`);
    };

    switch (name) {
      case '-h':
      case '--help':
        rejectInlineValue();
        parsed.help = true;
        break;

      case '--local':
        rejectInlineValue();
        parsed.mode = 'local';
        break;

      case '--actor':
        rejectInlineValue();
        parsed.mode = 'actor';
        break;

      case '-i':
      case '--input': {
        const value = readValue().trim();
        if (!value) throw new CliUsageError(`${name} requires a non-empty file path.`);
        parsed.inputPath = value;
        break;
      }

      case '-o':
      case '--output': {
        const value = readValue().trim();
        if (!value) throw new CliUsageError(`${name} requires a non-empty file path.`);
        parsed.outputPath = value;
        break;
      }

      case '-u':
      case '--urls': {
        const entries = splitUrlArgument(readValue());
        if (entries.length === 0) throw new CliUsageError(`${name} requires at least one URL.`);
        parsed.urls.push(...entries);
        break;
      }

      case '--maxConcurrency':
      case '--max-concurrency':
        parsed.overrides.maxConcurrency = parseIntegerOption(name, readValue(), 1, 20);
        break;

      case '--timeoutMs':
      case '--timeout-ms':
        parsed.overrides.timeoutMs = parseIntegerOption(name, readValue(), 250, 60000);
        break;

      case '--checkAiBots':
      case '--check-ai-bots':
        parsed.overrides.checkAiBots = inlineValue === null ? true : parseBooleanFlag(name, inlineValue);
        break;

      case '--no-checkAiBots':
      case '--no-check-ai-bots':
        rejectInlineValue();
        parsed.overrides.checkAiBots = false;
        break;

      case '--includeRecommendations':
      case '--include-recommendations':
        parsed.overrides.includeRecommendations =
          inlineValue === null ? true : parseBooleanFlag(name, inlineValue);
        break;

      case '--no-includeRecommendations':
      case '--no-include-recommendations':
      case '--no-recommendations':
        rejectInlineValue();
        parsed.overrides.includeRecommendations = false;
        break;

      default:
        if (name.startsWith('-')) {
          throw new CliUsageError(`Unknown option: ${name}`);
        }
        if (inlineValue !== null) {
          throw new CliUsageError(`Unexpected argument "${token}". Use --urls for comma-separated URLs.`);
        }
        parsed.urls.push(token.trim());
        break;
    }

    index += 1;
  }

  return parsed;
}

function hasLocalCliSignals(parsed) {
  return (
    Boolean(parsed.inputPath) ||
    parsed.urls.length > 0 ||
    parsed.outputPath !== DEFAULT_OUTPUT ||
    Object.keys(parsed.overrides).length > 0
  );
}

/**
 * Decide between Apify SDK mode and local CLI mode.
 * Apify cloud (APIFY_IS_AT_HOME) and `apify run` (APIFY_LOCAL_STORAGE_DIR) use
 * SDK mode when no explicit CLI arguments are supplied. Explicit flags always
 * select local mode unless --actor is passed.
 */
export function detectRunMode(parsed, env = process.env) {
  if (parsed.mode === 'local' || parsed.mode === 'actor') return parsed.mode;
  if (parsed.help) return 'local';
  const inApifyRuntime = Boolean(
    env.APIFY_IS_AT_HOME === '1' || env.APIFY_ACTOR_ID || env.APIFY_LOCAL_STORAGE_DIR,
  );
  return inApifyRuntime && !hasLocalCliSignals(parsed) ? 'actor' : 'local';
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonInputFile(inputPath) {
  let raw;
  try {
    raw = await fs.readFile(inputPath, 'utf8');
  } catch (error) {
    throw new CliError(`Cannot read input file ${inputPath}: ${error.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new CliError(`Input file ${inputPath} is not valid JSON: ${error.message}`);
  }

  if (Array.isArray(parsed)) return { urls: parsed };
  if (parsed && typeof parsed === 'object') return parsed;
  throw new CliError('Input JSON must be an object with a "urls" array or a JSON array of URLs.');
}

/**
 * Run the zero-dependency local CLI. `io` is injectable for tests:
 *   { cwd, stdout, stderr, allowPrivateNetworks }
 * `allowPrivateNetworks` is a trusted-code-only test hook for local mock HTTP
 * servers. It is not exposed as a command-line option or JSON input field.
 */
export async function runLocalCli(argv = [], io = {}) {
  const cwd = io.cwd ? path.resolve(io.cwd) : process.cwd();
  const stdout = typeof io.stdout === 'function' ? io.stdout : (text) => process.stdout.write(text);
  const stderr = typeof io.stderr === 'function' ? io.stderr : (text) => process.stderr.write(text);

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.help) {
      stdout(HELP_TEXT);
      return { exitCode: 0, help: true };
    }

    let fileInput = null;
    let inputPath = parsed.inputPath ? path.resolve(cwd, parsed.inputPath) : null;

    if (!inputPath && parsed.urls.length === 0) {
      const defaultInput = path.resolve(cwd, 'input.json');
      if (await fileExists(defaultInput)) {
        inputPath = defaultInput;
      } else {
        throw new CliUsageError(
          'No input provided. Pass --urls, pass --input <file>, or create ./input.json. Use --help for usage.',
        );
      }
    }

    if (inputPath) fileInput = await readJsonInputFile(inputPath);

    const combinedInput = { ...(fileInput || {}), ...parsed.overrides };
    if (parsed.urls.length > 0) combinedInput.urls = parsed.urls;
    else if (fileInput && fileInput.urls !== undefined) combinedInput.urls = fileInput.urls;

    normalizeInput(combinedInput);

    const outputPath = path.resolve(cwd, parsed.outputPath || DEFAULT_OUTPUT);
    const batch = await runAuditBatch(combinedInput, {
      allowPrivateNetworks: io.allowPrivateNetworks === true,
    });

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, `${JSON.stringify(batch.results, null, 2)}\n`, 'utf8');

    const lines = batch.results.map((result, index) => {
      const tag = result.status === 'completed' ? result.grade : 'F';
      const score = String(result.score).padStart(3, ' ');
      const errorSuffix = result.error ? ` (${result.error.code})` : '';
      return `[${index + 1}/${batch.results.length}] ${tag} ${score}/100 ${result.status.padEnd(9)} ${result.url || '(empty URL)'}${errorSuffix}`;
    });
    lines.push('');
    lines.push(
      `Audited ${batch.meta.totalUrls} URL(s) in ${(batch.meta.durationMs / 1000).toFixed(2)}s: ${batch.meta.completed} completed, ${batch.meta.failed} not completed, ${batch.meta.billable} billable audit(s).`,
    );
    lines.push(`Saved ${batch.results.length} result(s) to ${outputPath}`);
    stdout(`${lines.join('\n')}\n`);

    const exitCode = batch.meta.completed > 0 ? 0 : 1;
    if (exitCode !== 0) {
      stderr('No URL completed an audit. Inspect the error records in the output file.\n');
    }
    return { exitCode, outputPath, results: batch.results, meta: batch.meta };
  } catch (error) {
    if (error instanceof CliUsageError) {
      stderr(`Error: ${error.message}\n\n${HELP_TEXT}`);
      return { exitCode: 1, error };
    }
    if (error instanceof CliError || error instanceof AuditInputError) {
      stderr(`Error: ${error.message}\n`);
      return { exitCode: 1, error };
    }
    stderr(`Unexpected error: ${error?.stack || error}\n`);
    return { exitCode: 1, error };
  }
}

/**
 * Load the optional Apify SDK. Returns null only when the "apify" package itself
 * is not installed, which lets `node src/main.js` run locally without npm install.
 */
export async function loadApifyActor() {
  try {
    const sdk = await import('apify');
    const Actor = sdk.Actor ?? sdk.default?.Actor;
    if (!Actor) throw new Error('The installed "apify" package does not export Actor.');
    return Actor;
  } catch (error) {
    const message = String(error?.message || '');
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && /Cannot find package ['"]apify['"]/.test(message)) {
      return null;
    }
    throw error;
  }
}

/**
 * Apify SDK execution path. Apify charges the configured "actor-start" event
 * automatically; this function charges "url-audited" once for each billable
 * (completed) audit after its record has been pushed to the dataset.
 *
 * `ActorOverride` and `runtime.allowPrivateNetworks` are trusted-code-only test
 * hooks; normal runs call runActorMode() with no arguments.
 */
export async function runActorMode(ActorOverride = null, runtime = {}) {
  const Actor = ActorOverride || (await loadApifyActor());
  if (!Actor) {
    console.error(
      'Apify SDK is not installed. Run "npm install", or use local CLI mode, for example: node src/main.js --urls https://example.com',
    );
    return 1;
  }

  await Actor.init();
  try {
    const rawInput = (await Actor.getInput()) ?? {};
    const normalized = normalizeInput(rawInput);
    console.log(`Starting AI & agent readiness audit for ${normalized.urls.length} URL(s).`);

    let chargeCount = 0;
    let chargeFailures = 0;

    // Workers finish out of order. Buffer results briefly and push/charge in input order so the
    // dataset is deterministic while still streaming as soon as the next URL in line is ready.
    const pendingResults = new Map();
    let nextPushIndex = 0;
    let flushChain = Promise.resolve();
    let flushError = null;

    const pushAndCharge = async (result) => {
      await Actor.pushData(result);
      if (!result.billable) return;
      try {
        await Actor.charge({ eventName: 'url-audited' });
        chargeCount += 1;
      } catch (error) {
        // A billing API hiccup or missing PPE event must not discard an audit the user already received.
        chargeFailures += 1;
        console.warn(`Could not charge url-audited for ${result.url}: ${error?.message || error}`);
      }
    };

    const scheduleFlush = () => {
      flushChain = flushChain
        .then(async () => {
          if (flushError) return;
          while (pendingResults.has(nextPushIndex)) {
            const nextResult = pendingResults.get(nextPushIndex);
            pendingResults.delete(nextPushIndex);
            nextPushIndex += 1;
            await pushAndCharge(nextResult);
          }
        })
        .catch((error) => {
          flushError = error;
        });
    };

    const batch = await runAuditBatch(rawInput, {
      allowPrivateNetworks: runtime?.allowPrivateNetworks === true,
      onResult: async (result, index) => {
        pendingResults.set(index, result);
        scheduleFlush();
        await flushChain;
      },
    });
    if (flushError) throw flushError;

    const completedResults = batch.results.filter((result) => result.status === 'completed');
    const averageScore =
      completedResults.length > 0
        ? Math.round(completedResults.reduce((sum, result) => sum + result.score, 0) / completedResults.length)
        : null;

    const summary = {
      actor: 'web-agent-readiness-auditor',
      engineVersion: ENGINE_VERSION,
      totalUrls: batch.meta.totalUrls,
      completed: batch.meta.completed,
      failed: batch.meta.failed,
      billable: batch.meta.billable,
      urlAuditedCharges: chargeCount,
      chargeFailures,
      averageScore,
      durationMs: batch.meta.durationMs,
      finishedAt: new Date().toISOString(),
    };

    if (typeof Actor.setValue === 'function') {
      await Actor.setValue('AUDIT_SUMMARY', summary);
    }

    console.log(
      `Audited ${summary.completed}/${summary.totalUrls} URL(s), pushed ${batch.results.length} dataset item(s), and charged ${chargeCount} url-audited event(s). Average completed score: ${averageScore ?? 'n/a'}.`,
    );
    if (chargeFailures > 0) {
      console.warn(
        `${chargeFailures} url-audited charge(s) failed. Verify that Pay per event is enabled with the "url-audited" event in Apify Console.`,
      );
    }

    await Actor.exit();
    return 0;
  } catch (error) {
    const message = `web-agent-readiness-auditor failed: ${error?.message || error}`;
    console.error(message);
    if (typeof Actor.fail === 'function') {
      try {
        await Actor.fail(message);
      } catch {
        // Actor.fail signals failure to the platform; keep exit code 1 as a guard.
      }
    }
    process.exitCode = 1;
    return 1;
  }
}

/**
 * Programmatic entry point. Explicit local args select CLI mode; otherwise an
 * Apify runtime environment selects SDK mode. --local and --actor override both.
 */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n\n${HELP_TEXT}`);
    return 1;
  }

  const mode = detectRunMode(parsed);
  if (mode === 'actor') return runActorMode();

  const { exitCode } = await runLocalCli(argv);
  return exitCode;
}

function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  const currentFile = fileURLToPath(import.meta.url);
  const resolvedEntry = path.resolve(entry);
  return process.platform === 'win32'
    ? currentFile.toLowerCase() === resolvedEntry.toLowerCase()
    : currentFile === resolvedEntry;
}

if (isDirectExecution()) {
  main()
    .then((exitCode) => {
      if (typeof exitCode === 'number' && exitCode !== 0) process.exitCode = exitCode;
    })
    .catch((error) => {
      console.error(error?.stack || error);
      process.exitCode = 1;
    });
}
