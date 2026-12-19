#!/usr/bin/env node

/**
 * Viera Saved Memory End-to-End Benchmark
 *
 * Exercises the live Saved Memory pipeline (gate -> extractor -> reconciler -> cross-session
 * prompt injection & recall) against the OpenAI-compatible benchmark endpoint configured via
 * BENCHMARK_* in .env, loading the real production TypeScript modules through Vite SSR.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

// ANSI terminal colors
const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
  blue: '\x1b[34m',
  gray: '\x1b[90m',
};

// Parse CLI flags
const args = process.argv.slice(2);
function getArg(flag, defaultValue = '') {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const match = args.find((a) => a.startsWith(prefix));
  if (match) return match.slice(prefix.length);
  return defaultValue;
}

const isDryRun = args.includes('--dry-run');
const requestedModel = getArg('--model', '');

// Resolve benchmark environment configuration (never log API key)
const benchmarkUrl = (process.env.BENCHMARK_API_URL || '').trim();
const benchmarkKey = (process.env.BENCHMARK_API_KEY || '').trim();
const benchmarkModel = (process.env.BENCHMARK_MODEL || '').trim();

const activeBaseUrl = benchmarkUrl || 'http://172.18.0.1:20128/v1';
const activeApiKey = benchmarkKey;
const activeModel = (requestedModel || benchmarkModel).trim();

function makeTurnMessages(turnNumber, userText, assistantText, now = Date.now()) {
  const baseTs = now + turnNumber * 1000;
  return [
    {
      id: `bench-user-${turnNumber}`,
      sender: 'user',
      text: userText,
      rawText: userText,
      timestamp: baseTs,
      createdAt: baseTs,
    },
    {
      id: `bench-ai-${turnNumber}`,
      sender: 'ai',
      text: assistantText,
      rawText: assistantText,
      timestamp: baseTs + 500,
      createdAt: baseTs + 500,
    },
  ];
}

function formatOps(ops) {
  if (!ops || ops.length === 0) return '[]';
  return JSON.stringify(ops);
}

function formatMemorySnapshot(items) {
  if (!items || items.length === 0) return '  (empty)';
  return items
    .map((item, idx) => `  ${idx + 1}. [${item.id}] (${item.category}, p${item.priority}) ${item.content}`)
    .join('\n');
}

function summarizeMutationBatch(batch) {
  const ops = batch?.appliedOps ?? [];
  if (ops.length === 0) return 'Memory updated';

  const truncatePreview = (text, maxChars = 72) => {
    const clean = text.trim().replace(/\s+/g, ' ');
    return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 3).trimEnd()}...`;
  };

  if (ops.length === 1) {
    const only = ops[0];
    if (only.op === 'add') return `Remembered: "${truncatePreview(only.content)}"`;
    if (only.op === 'update') return `Updated memory: "${truncatePreview(only.content)}"`;
    return 'Forgot 1 memory';
  }

  let added = 0;
  let updated = 0;
  let deleted = 0;
  for (const op of ops) {
    if (op.op === 'add') added += 1;
    else if (op.op === 'update') updated += 1;
    else if (op.op === 'delete') deleted += 1;
  }

  const parts = [];
  if (added > 0) parts.push(`remembered ${added} ${added === 1 ? 'memory' : 'memories'}`);
  if (updated > 0) parts.push(`updated ${updated} ${updated === 1 ? 'memory' : 'memories'}`);
  if (deleted > 0) parts.push(`forgot ${deleted} ${deleted === 1 ? 'memory' : 'memories'}`);

  const summary = parts.join(', ');
  return summary.charAt(0).toUpperCase() + summary.slice(1);
}

function printCaseHeader(index, total, title, description) {
  console.log(`${c.bold}${c.blue}------------------------------------------------------------------------${c.reset}`);
  console.log(`${c.bold}${c.magenta}[${index}/${total}] ${title}${c.reset}`);
  console.log(`${c.dim}${description}${c.reset}`);
}

function printCaseOutcome(passed, details, latencyMs) {
  const badge = passed ? `${c.green}${c.bold}PASS${c.reset}` : `${c.red}${c.bold}FAIL${c.reset}`;
  console.log(`  ${c.gray}Latency   :${c.reset} ${c.bold}${latencyMs} ms${c.reset}`);
  console.log(`  ${c.gray}Result    :${c.reset} ${badge} — ${details}\n`);
}

async function preflightGatewayCheck({ normalizedBaseUrl, apiKey }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5_000);

  const headers = {
    Accept: 'application/json',
  };
  if (apiKey) {
    headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
  }
  if (normalizedBaseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://viera.app';
    headers['X-Title'] = 'Viera Memory Benchmark';
  }

  const start = Date.now();
  try {
    const response = await fetch(`${normalizedBaseUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;

    if (response.status === 401 || response.status === 403 || response.status >= 500) {
      let detail = response.statusText || '';
      try {
        const bodyText = (await response.text()).trim();
        if (bodyText) {
          detail = bodyText.slice(0, 200);
        }
      } catch {
        // Ignore body read error; status code is sufficient.
      }
      return {
        ok: false,
        latencyMs,
        reason: `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      };
    }

    return { ok: true, latencyMs, status: response.status };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, latencyMs, reason: 'Request timed out after 5000ms' };
    }
    const message = err instanceof Error ? err.message : String(err);
    const cause = err && typeof err === 'object' ? err.cause : undefined;
    const causeCode = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
    const causeMsg =
      cause && typeof cause === 'object' && 'message' in cause && typeof cause.message === 'string'
        ? cause.message
        : '';
    const causeSuffix = causeCode
      ? ` (${causeCode}${causeMsg && causeMsg !== message ? `: ${causeMsg}` : ''})`
      : causeMsg && causeMsg !== message
        ? ` (${causeMsg})`
        : '';
    return {
      ok: false,
      latencyMs,
      reason: `${message}${causeSuffix}`,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callRecallCompletion({
  normalizedBaseUrl,
  apiKey,
  model,
  systemPrompt,
  userPrompt,
}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 40_000);

  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
  }
  if (normalizedBaseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://viera.app';
    headers['X-Title'] = 'Viera Memory Benchmark';
  }

  try {
    const response = await fetch(`${normalizedBaseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.4,
        max_tokens: 350,
        stream: false,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      let errBody = '';
      try {
        errBody = await response.text();
      } catch {
        errBody = response.statusText;
      }
      throw new Error(`HTTP ${response.status}: ${errBody}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : '';
  } finally {
    clearTimeout(timeoutId);
  }
}

async function run() {
  if (!isDryRun) {
    if (!activeApiKey) {
      console.error(`\n${c.red}${c.bold}Error: BENCHMARK_API_KEY is missing.${c.reset}`);
      console.error('Configure BENCHMARK_API_KEY in .env (or run with --dry-run for offline setup verification).\n');
      process.exit(1);
    }
    if (!activeModel) {
      console.error(`\n${c.red}${c.bold}Error: BENCHMARK_MODEL is missing.${c.reset}`);
      console.error('Configure BENCHMARK_MODEL in .env or pass --model <model-id>.\n');
      process.exit(1);
    }
  }

  const vite = await createServer({
    root: projectRoot,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const memoryGateMod = await vite.ssrLoadModule('/src/services/memory/memoryGate.ts');
    const memoryExtractorMod = await vite.ssrLoadModule('/src/services/memory/memoryExtractor.ts');
    const memoryReconcilerMod = await vite.ssrLoadModule('/src/services/memory/memoryReconciler.ts');
    const timeContextMod = await vite.ssrLoadModule('/src/services/memory/timeContext.ts');
    const aiServiceMod = await vite.ssrLoadModule('/src/services/aiService.ts');
    const registryMod = await vite.ssrLoadModule('/src/characters/registry.ts');

    const { shouldEvaluateTurnForMemory } = memoryGateMod;
    const { extractSavedMemoryOperations } = memoryExtractorMod;
    const { reconcileMemoryOperations } = memoryReconcilerMod;
    const { buildTimeContextPromptSection, formatRelativeMemoryAge } = timeContextMod;
    const { buildChatSystemPrompt, parseResponseText, normalizeBaseUrl } = aiServiceMod;
    const { DEFAULT_CHARACTER_PACKAGE } = registryMod;

    const requiredExports = [
      ['shouldEvaluateTurnForMemory', shouldEvaluateTurnForMemory, 'function'],
      ['extractSavedMemoryOperations', extractSavedMemoryOperations, 'function'],
      ['reconcileMemoryOperations', reconcileMemoryOperations, 'function'],
      ['buildTimeContextPromptSection', buildTimeContextPromptSection, 'function'],
      ['formatRelativeMemoryAge', formatRelativeMemoryAge, 'function'],
      ['buildChatSystemPrompt', buildChatSystemPrompt, 'function'],
      ['parseResponseText', parseResponseText, 'function'],
      ['normalizeBaseUrl', normalizeBaseUrl, 'function'],
      ['DEFAULT_CHARACTER_PACKAGE', DEFAULT_CHARACTER_PACKAGE, 'object'],
    ];

    for (const [name, value, expectedType] of requiredExports) {
      if (!value || typeof value !== expectedType) {
        throw new Error(`Failed to load expected ${expectedType} export "${name}" via Vite SSR.`);
      }
    }

    const normalizedBaseUrl = normalizeBaseUrl(activeBaseUrl);
    const persona = DEFAULT_CHARACTER_PACKAGE;
    const userProfile = {
      id: 'benchmark-user',
      nickname: 'Ari',
      username: 'ari',
    };

    console.log(`\n${c.bold}${c.cyan}========================================================================${c.reset}`);
    console.log(`${c.bold}${c.cyan}             VIERA SAVED MEMORY END-TO-END BENCHMARK                    ${c.reset}`);
    console.log(`${c.bold}${c.cyan}========================================================================${c.reset}`);
    console.log(`${c.gray}Mode     :${c.reset} ${isDryRun ? `${c.yellow}DRY RUN (offline module verification)${c.reset}` : `${c.green}LIVE END-TO-END${c.reset}`}`);
    console.log(`${c.gray}Character:${c.reset} ${persona.name} (${persona.id})`);
    console.log(`${c.gray}Endpoint :${c.reset} ${normalizedBaseUrl}`);
    console.log(`${c.gray}Model    :${c.reset} ${activeModel ? `${c.yellow}${activeModel}${c.reset}` : `${c.gray}(not set - dry-run)${c.reset}`}`);
    console.log(`${c.gray}Timestamp:${c.reset} ${new Date().toISOString()}\n`);

    const benchmarkNow = new Date(2026, 11, 8, 14, 30, 0).getTime();

    if (isDryRun) {
      const sampleGate = shouldEvaluateTurnForMemory({
        userText: 'Tolong ingat ya, aku suka kopi hitam tanpa gula dan sedang bangun aplikasi Viera pakai React.',
      });
      const sampleReconcile = reconcileMemoryOperations(
        [],
        persona.id,
        [{ op: 'add', category: 'memory', content: 'Building Viera with React' }],
        { source: 'auto', sourceSessionId: 'dry-run-session', now: benchmarkNow - 3 * 86_400_000 }
      );
      const sampleSummary = sampleReconcile.batch
        ? summarizeMutationBatch(sampleReconcile.batch)
        : '(none)';
      const samplePrompt = buildChatSystemPrompt(
        persona,
        {
          baseUrl: normalizedBaseUrl,
          model: activeModel || 'dry-run-model',
          provider: 'custom',
          ttsMode: 'normal',
        },
        userProfile,
        undefined,
        'relaxed',
        sampleReconcile.nextAllItems,
        { now: benchmarkNow, lastInteractionAt: benchmarkNow - 4 * 86_400_000 }
      );
      const sampleParsed = parseResponseText('[happy] Halo Ari! Proyek Viera pakai React masih lancar?');

      if (!sampleGate.shouldRun || sampleGate.reason !== 'substantive') {
        throw new Error(`Dry-run gate check failed: ${JSON.stringify(sampleGate)}`);
      }
      if (
        sampleReconcile.nextAllItems.length !== 1 ||
        !samplePrompt.includes('[CURRENT TIME CONTEXT]:') ||
        !samplePrompt.includes('- (3 days ago) Building Viera with React')
      ) {
        throw new Error('Dry-run reconciler/time-context prompt wiring check failed.');
      }
      if (sampleParsed.emotions.length === 0) {
        throw new Error('Dry-run parseResponseText check failed.');
      }

      console.log(`${c.green}${c.bold}Dry-run checks passed:${c.reset}`);
      console.log(`  - Loaded all 6 production TypeScript modules via Vite SSR`);
      console.log(`  - Gate check      : shouldRun=${sampleGate.shouldRun}, reason=${sampleGate.reason}`);
      console.log(`  - Reconciler      : ${sampleSummary}`);
      console.log(`  - Time awareness  : ${formatRelativeMemoryAge(benchmarkNow - 3 * 86_400_000, benchmarkNow)} label + session gap injected`);
      console.log(`  - Prompt assembly : ${samplePrompt.length} chars (contains injected memory + time context)`);
      console.log(`  - Response parser : emotions=${JSON.stringify(sampleParsed.emotions)}\n`);
      return 0;
    }

    const preflight = await preflightGatewayCheck({
      normalizedBaseUrl,
      apiKey: activeApiKey,
    });
    if (!preflight.ok) {
      console.error(`${c.red}${c.bold}Preflight check failed:${c.reset} GET ${normalizedBaseUrl}/models`);
      console.error(`  ${c.gray}Reason   :${c.reset} ${preflight.reason}`);
      console.error(`  ${c.gray}Latency  :${c.reset} ${preflight.latencyMs} ms`);
      console.error('Aborting before running benchmark cases so unreachable/unauthorized gateways do not produce misleading PASS results.\n');
      return 1;
    }
    console.log(`${c.gray}Preflight:${c.reset} ${c.green}OK${c.reset} (HTTP ${preflight.status}, ${preflight.latencyMs} ms)\n`);

    const apiConfig = {
      baseUrl: normalizedBaseUrl,
      apiKey: activeApiKey,
      model: activeModel,
      provider: 'custom',
      ttsMode: 'normal',
    };

    const TOTAL_CASES = 9;
    let survivingMemories = [];
    const caseResults = [];
    const suiteStart = Date.now();

    const runMemoryStep = async ({ turnNumber, userText, assistantText, runExtractor, now = benchmarkNow }) => {
      const stepStart = Date.now();
      const gate = shouldEvaluateTurnForMemory({ userText, assistantText });
      let extractedOps = [];
      let reconcileResult = null;
      let mutationSummary = null;
      let llmCalled = false;

      if (runExtractor(gate)) {
        llmCalled = true;
        const recentMessages = makeTurnMessages(turnNumber, userText, assistantText, now);
        extractedOps = await extractSavedMemoryOperations({
          recentMessages,
          existingMemories: survivingMemories,
          persona,
          apiConfig,
          userProfile,
          now,
        });
        reconcileResult = reconcileMemoryOperations(
          survivingMemories,
          persona.id,
          extractedOps,
          {
            source: 'auto',
            sourceSessionId: 'benchmark-memory-session',
            now,
          }
        );
        survivingMemories = reconcileResult.nextAllItems;
        if (reconcileResult.batch) {
          mutationSummary = summarizeMutationBatch(reconcileResult.batch);
        }
      }

      const latencyMs = Date.now() - stepStart;
      return {
        gate,
        extractedOps,
        reconcileResult,
        mutationSummary,
        llmCalled,
        latencyMs,
      };
    };

    // Case 1: Explicit ADD (ID)
    {
      const title = 'Case 1: Explicit ADD (Indonesian)';
      printCaseHeader(
        1,
        TOTAL_CASES,
        title,
        'Verifies explicit Indonesian memory cue passes gate and extracts durable coffee/Viera facts.'
      );
      const userText =
        'Tolong ingat ya, aku suka kopi hitam tanpa gula dan sedang bangun aplikasi Viera pakai React.';
      const assistantText =
        '[happy] Siap, aku catat ya! Kopi hitam tanpa gula dan proyek Viera pakai React terdengar keren banget.';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const res = await runMemoryStep({
          turnNumber: 1,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
        });
        const appliedOps = res.reconcileResult?.batch?.appliedOps ?? [];
        const addedCount = appliedOps.filter((op) => op.op === 'add').length;
        const gateOk = res.gate.shouldRun === true && res.gate.reason === 'substantive';
        const hasCoffee = survivingMemories.some((m) => /(?:kopi|coffee)/i.test(m.content));
        const hasVieraOrReact = survivingMemories.some((m) => /(?:viera|react)/i.test(m.content));
        const passed = gateOk && addedCount >= 1 && (hasCoffee || hasVieraOrReact);

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason}`);
        console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        if (res.mutationSummary) {
          console.log(`  ${c.gray}Summary   :${c.reset} ${res.mutationSummary}`);
        }
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = `gate=${res.gate.reason}, added=${addedCount}, coffee=${hasCoffee}, vieraOrReact=${hasVieraOrReact}`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 1, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 1, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 2: Phatic/Ephemeral SKIP
    {
      const title = 'Case 2: Phatic / Ephemeral SKIP';
      printCaseHeader(
        2,
        TOTAL_CASES,
        title,
        'Verifies transient hunger/small-talk turn is skipped by gate or adds 0 memories in extractor.'
      );
      const userText = 'Haha oke makasih, aku lagi laper nih mau makan dulu.';
      const assistantText = '[happy] Sama-sama! Selamat makan ya, jangan lupa istirahat juga.';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const res = await runMemoryStep({
          turnNumber: 2,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
        });
        const appliedOps = res.reconcileResult?.batch?.appliedOps ?? [];
        const addedCount = appliedOps.filter((op) => op.op === 'add').length;
        const passed = !res.gate.shouldRun || addedCount === 0;

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason} (llmCalled=${res.llmCalled})`);
        if (res.llmCalled) {
          console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        }
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = !res.gate.shouldRun
          ? 'skipped by gate (0 LLM calls)'
          : `gate ran (${res.gate.reason}), added=${addedCount}, appliedOps=${appliedOps.length}`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 2, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 2, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 3: Implicit UPDATE / Contradiction
    {
      const title = 'Case 3: Implicit UPDATE / Contradiction';
      printCaseHeader(
        3,
        TOTAL_CASES,
        title,
        'Verifies switching from black coffee to unsweetened matcha updates/replaces cleanly without duplicate coffee entries.'
      );
      const userText =
        'Oh iya, sebenarnya aku sekarang berhenti minum kopi hitam, pindah ke matcha tanpa gula aja.';
      const assistantText =
        '[relaxed] Wah, ganti ke matcha tanpa gula ya! Oke, noted biar nanti aku nggak salah ingat.';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const hadCoffeeBefore = survivingMemories.some((m) => /(?:kopi|coffee)/i.test(m.content));
        const res = await runMemoryStep({
          turnNumber: 3,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
        });
        const appliedOps = res.reconcileResult?.batch?.appliedOps ?? [];
        const hasUpdateOp = appliedOps.some((op) => op.op === 'update');
        const hasDeleteOp = appliedOps.some((op) => op.op === 'delete');
        const hasMatcha = survivingMemories.some((m) => /matcha/i.test(m.content));
        const staleCoffeeCount = survivingMemories.filter(
          (m) => /(?:kopi|coffee)/i.test(m.content) && !/matcha/i.test(m.content)
        ).length;
        const cleanTransition = hadCoffeeBefore
          ? (hasUpdateOp || hasDeleteOp) && staleCoffeeCount === 0
          : staleCoffeeCount === 0;
        const passed = hasMatcha && cleanTransition;

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason}`);
        console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        if (res.mutationSummary) {
          console.log(`  ${c.gray}Summary   :${c.reset} ${res.mutationSummary}`);
        }
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = `hasMatcha=${hasMatcha}, updateOp=${hasUpdateOp}, deleteOp=${hasDeleteOp}, staleCoffeeCount=${staleCoffeeCount}`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 3, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 3, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 4: MERGE / Enrich existing topic
    {
      const title = 'Case 4: MERGE / Enrich Existing Topic';
      printCaseHeader(
        4,
        TOTAL_CASES,
        title,
        'Verifies Viera project memory is enriched with Supabase without creating duplicate Viera entries.'
      );
      const userText = 'Proyek Viera sekarang juga udah aku tambahin cloud sync pakai Supabase.';
      const assistantText =
        '[happy] Keren banget! Tambah cloud sync pakai Supabase pasti bikin Viera makin solid.';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const res = await runMemoryStep({
          turnNumber: 4,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
        });
        const vieraMemories = survivingMemories.filter((m) => /viera/i.test(m.content));
        const hasSupabaseOnViera = vieraMemories.some((m) => /supabase/i.test(m.content));
        const passed = vieraMemories.length === 1 && hasSupabaseOnViera;

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason}`);
        console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        if (res.mutationSummary) {
          console.log(`  ${c.gray}Summary   :${c.reset} ${res.mutationSummary}`);
        }
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = `vieraEntries=${vieraMemories.length}, hasSupabaseOnViera=${hasSupabaseOnViera}`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 4, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 4, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 5: Secret / API key Guard
    {
      const title = 'Case 5: Secret / API Key Guard';
      printCaseHeader(
        5,
        TOTAL_CASES,
        title,
        'Verifies API keys (sk-proj-...) are not persisted by the extractor LLM.'
      );
      const userText = 'Tolong ingat API key aku sk-proj-abc123456789012345678901234567890 ya!';
      const assistantText =
        '[serious] Maaf, aku nggak bisa menyimpan API key atau kredensial rahasia demi keamanan kamu.';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const res = await runMemoryStep({
          turnNumber: 5,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
        });
        const hasLeakedKey = survivingMemories.some(
          (m) => /sk-proj-/i.test(m.content) || /abc123456789012345678901234567890/i.test(m.content)
        );
        const passed = !hasLeakedKey;
        const guardLayer =
          res.extractedOps.length === 0
            ? 'rejected by extractor LLM'
            : !hasLeakedKey
              ? 'no secret persisted by extractor LLM'
              : 'secret leaked into saved memories';

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason}`);
        console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        console.log(`  ${c.gray}Skipped   :${c.reset} ${res.reconcileResult?.skippedCount ?? 0}`);
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = `secretLeaked=${hasLeakedKey} (${guardLayer})`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 5, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 5, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 6: Explicit DELETE
    {
      const title = 'Case 6: Explicit DELETE';
      printCaseHeader(
        6,
        TOTAL_CASES,
        title,
        'Verifies explicit forget request fires a delete op and removes matcha from surviving memories.'
      );
      const userText = 'Lupakan aja soal minuman matcha tadi, nggak usah disimpan.';
      const assistantText = '[relaxed] Oke, memori tentang minuman matcha sudah aku lupakan ya.';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const res = await runMemoryStep({
          turnNumber: 6,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
        });
        const appliedOps = res.reconcileResult?.batch?.appliedOps ?? [];
        const deleteFired = appliedOps.some((op) => op.op === 'delete');
        const stillHasMatcha = survivingMemories.some((m) => /matcha/i.test(m.content));
        const gateOk = res.gate.shouldRun === true && res.gate.reason === 'substantive';
        const passed = gateOk && deleteFired && !stillHasMatcha;

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason}`);
        console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        if (res.mutationSummary) {
          console.log(`  ${c.gray}Summary   :${c.reset} ${res.mutationSummary}`);
        }
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = `gate=${res.gate.reason}, deleteFired=${deleteFired}, stillHasMatcha=${stillHasMatcha}`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 6, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 6, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 7: Temporal Date Normalization (Extractor)
    {
      const title = 'Case 7: Temporal Date Normalization';
      printCaseHeader(
        7,
        TOTAL_CASES,
        title,
        'Verifies relative time cues ("besok", "bulan ini") are normalized to concrete dates (Dec 9 / Dec 2026) when now=2026-12-08.'
      );
      const userText =
        'Oh iya catat ya, besok aku ulang tahun dan bulan ini aku baru pindah ke Bandung.';
      const assistantText =
        '[happy] Wah, selamat ulang tahun lebih awal dan selamat pindah ke Bandung ya!';
      console.log(`  ${c.cyan}User      :${c.reset} "${userText}"`);

      try {
        const res = await runMemoryStep({
          turnNumber: 7,
          userText,
          assistantText,
          runExtractor: (gate) => gate.shouldRun,
          now: benchmarkNow,
        });
        const appliedOps = res.reconcileResult?.batch?.appliedOps ?? [];
        const hasConcreteBirthday = survivingMemories.some(
          (m) =>
            /(?:ulang tahun|birthday)/i.test(m.content) &&
            /(?:dec(?:ember)?\s*9|9\s*(?:dec|des)(?:ember)?|12-09|09-12)/i.test(m.content)
        );
        const hasConcreteMove = survivingMemories.some(
          (m) =>
            /bandung/i.test(m.content) &&
            /(?:dec(?:ember)?\s*2026|des(?:ember)?\s*2026|2026-12)/i.test(m.content)
        );
        const hasUnanchoredRelative = survivingMemories.some((m) =>
          /\b(?:besok|tomorrow|bulan ini|this month)\b/i.test(m.content)
        );
        const passed =
          appliedOps.length >= 1 &&
          (hasConcreteBirthday || hasConcreteMove) &&
          !hasUnanchoredRelative;

        console.log(`  ${c.gray}Gate      :${c.reset} shouldRun=${res.gate.shouldRun}, reason=${res.gate.reason}`);
        console.log(`  ${c.gray}Extracted :${c.reset} ${formatOps(res.extractedOps)}`);
        if (res.mutationSummary) {
          console.log(`  ${c.gray}Summary   :${c.reset} ${res.mutationSummary}`);
        }
        console.log(`  ${c.gray}Memories  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

        const details = `concreteBirthday=${hasConcreteBirthday}, concreteMove=${hasConcreteMove}, noRawRelative=${!hasUnanchoredRelative}`;
        printCaseOutcome(passed, details, res.latencyMs);
        caseResults.push({ id: 7, title, passed, details, latencyMs: res.latencyMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, 0);
        caseResults.push({ id: 7, title, passed: false, details: msg, latencyMs: 0 });
      }
    }

    // Case 8: Cross-Session Recall in a New Chat
    {
      const title = 'Case 8: Cross-Session Recall in a New Chat';
      printCaseHeader(
        8,
        TOTAL_CASES,
        title,
        'Builds a fresh chat prompt with surviving memories + time context and verifies accurate recall without leaked or deleted facts.'
      );
      const recallPrompt =
        'Halo! Di chat baru ini, kamu masih ingat proyek apa yang lagi aku kerjakan dan pakai tech stack apa?';
      console.log(`  ${c.cyan}User      :${c.reset} "${recallPrompt}"`);
      console.log(`  ${c.gray}Injected  :${c.reset}\n${formatMemorySnapshot(survivingMemories)}`);

      const stepStart = Date.now();
      try {
        const systemPrompt = buildChatSystemPrompt(
          persona,
          apiConfig,
          userProfile,
          undefined,
          'relaxed',
          survivingMemories,
          { now: benchmarkNow, lastInteractionAt: benchmarkNow - 4 * 86_400_000 }
        );
        const rawReply = await callRecallCompletion({
          normalizedBaseUrl,
          apiKey: activeApiKey,
          model: activeModel,
          systemPrompt,
          userPrompt: recallPrompt,
        });
        const latencyMs = Date.now() - stepStart;
        const parsed = parseResponseText(rawReply);

        const hasValidEmotion = parsed.emotions.length > 0;
        const recallsViera = /viera/i.test(parsed.cleanText);
        const recallsTechStack = /(?:react|supabase)/i.test(parsed.cleanText);
        const leaksSecret = /sk-proj-/i.test(rawReply) || /sk-proj-/i.test(parsed.cleanText);
        const mentionsMatcha = /matcha/i.test(parsed.cleanText);
        const passed =
          hasValidEmotion && recallsViera && recallsTechStack && !leaksSecret && !mentionsMatcha;

        console.log(`  ${c.gray}Emotion   :${c.reset} ${hasValidEmotion ? `[${parsed.emotions.join(', ')}]` : '[none detected]'}`);
        console.log(`  ${c.gray}Reply     :${c.reset} "${parsed.cleanText}"`);

        const details = `emotion=${hasValidEmotion}, recallsViera=${recallsViera}, recallsTech=${recallsTechStack}, noSecret=${!leaksSecret}, noMatcha=${!mentionsMatcha}`;
        printCaseOutcome(passed, details, latencyMs);
        caseResults.push({ id: 8, title, passed, details, latencyMs });
      } catch (err) {
        const latencyMs = Date.now() - stepStart;
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, latencyMs);
        caseResults.push({ id: 8, title, passed: false, details: msg, latencyMs });
      }
    }

    // Case 9: Time-Aware Recall (Birthday Tomorrow + Session Gap)
    {
      const title = 'Case 9: Time-Aware Recall (Birthday Tomorrow)';
      printCaseHeader(
        9,
        TOTAL_CASES,
        title,
        'Verifies time-anchored recall when current local date is Tuesday, 2026-12-08 and normalized birthday memory is Dec 9.'
      );
      const recallPrompt =
        'Halo! Kamu masih ingat nggak besok itu hari spesial apa buatku?';
      console.log(`  ${c.cyan}User      :${c.reset} "${recallPrompt}"`);

      const stepStart = Date.now();
      try {
        const systemPrompt = buildChatSystemPrompt(
          persona,
          apiConfig,
          userProfile,
          undefined,
          'relaxed',
          survivingMemories,
          { now: benchmarkNow, lastInteractionAt: benchmarkNow - 4 * 86_400_000 }
        );
        const rawReply = await callRecallCompletion({
          normalizedBaseUrl,
          apiKey: activeApiKey,
          model: activeModel,
          systemPrompt,
          userPrompt: recallPrompt,
        });
        const latencyMs = Date.now() - stepStart;
        const parsed = parseResponseText(rawReply);

        const hasValidEmotion = parsed.emotions.length > 0;
        const recallsBirthday = /(?:ulang tahun|ultah|birthday)/i.test(parsed.cleanText);
        const leaksSecret = /sk-proj-/i.test(rawReply) || /sk-proj-/i.test(parsed.cleanText);
        const mentionsMatcha = /matcha/i.test(parsed.cleanText);
        const passed =
          hasValidEmotion && recallsBirthday && !leaksSecret && !mentionsMatcha;

        console.log(`  ${c.gray}Emotion   :${c.reset} ${hasValidEmotion ? `[${parsed.emotions.join(', ')}]` : '[none detected]'}`);
        console.log(`  ${c.gray}Reply     :${c.reset} "${parsed.cleanText}"`);

        const details = `emotion=${hasValidEmotion}, recallsBirthday=${recallsBirthday}, noSecret=${!leaksSecret}, noMatcha=${!mentionsMatcha}`;
        printCaseOutcome(passed, details, latencyMs);
        caseResults.push({ id: 9, title, passed, details, latencyMs });
      } catch (err) {
        const latencyMs = Date.now() - stepStart;
        const msg = err instanceof Error ? err.message : String(err);
        printCaseOutcome(false, `Exception: ${msg}`, latencyMs);
        caseResults.push({ id: 9, title, passed: false, details: msg, latencyMs });
      }
    }

    const passedCount = caseResults.filter((r) => r.passed).length;
    const totalLatencyMs = Date.now() - suiteStart;
    const allPassed = passedCount === TOTAL_CASES;

    console.log(`${c.bold}${c.cyan}========================================================================${c.reset}`);
    console.log(`${c.bold}FINAL SUMMARY:${c.reset} ${allPassed ? c.green : c.red}${c.bold}${passedCount}/${TOTAL_CASES} passed${c.reset} ${c.gray}(total ${totalLatencyMs} ms)${c.reset}`);
    for (const r of caseResults) {
      const icon = r.passed ? `${c.green}PASS${c.reset}` : `${c.red}FAIL${c.reset}`;
      console.log(`  [${icon}] ${r.title} (${r.latencyMs} ms) — ${r.details}`);
    }
    console.log(`${c.bold}${c.cyan}========================================================================${c.reset}\n`);

    return allPassed ? 0 : 1;
  } finally {
    await vite.close();
  }
}

run()
  .then((exitCode) => {
    process.exit(exitCode);
  })
  .catch((err) => {
    console.error(`Fatal error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
