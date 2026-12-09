#!/usr/bin/env node

/**
 * Viera Chat History Recall End-to-End Benchmark
 *
 * Exercises the live Title-Indexed Cross-Session Chat History Recall pipeline
 * (auto-titling -> Dual Gate -> JSON session selector -> excerpt formatting -> live recall)
 * against the OpenAI-compatible benchmark endpoint configured via BENCHMARK_* in .env.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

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
  const headers = { Accept: 'application/json' };
  if (apiKey) {
    headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
  }

  const start = Date.now();
  try {
    const response = await fetch(`${normalizedBaseUrl}/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      return { ok: false, latencyMs, reason: `HTTP ${response.status} ${response.statusText}` };
    }
    return { ok: true, latencyMs, status: response.status };
  } catch (err) {
    const latencyMs = Date.now() - start;
    return { ok: false, latencyMs, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function callChatCompletion({ normalizedBaseUrl, apiKey, model, systemPrompt, userPrompt }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 40_000);
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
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
        max_tokens: 300,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    const data = await response.json();
    return typeof data?.choices?.[0]?.message?.content === 'string'
      ? data.choices[0].message.content
      : '';
  } finally {
    clearTimeout(timeoutId);
  }
}

async function run() {
  if (!isDryRun) {
    if (!activeApiKey) {
      console.error(`\n${c.red}${c.bold}Error: BENCHMARK_API_KEY is missing.${c.reset}`);
      process.exit(1);
    }
    if (!activeModel) {
      console.error(`\n${c.red}${c.bold}Error: BENCHMARK_MODEL is missing.${c.reset}`);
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
    const titleMod = await vite.ssrLoadModule('/src/services/memory/sessionTitleService.ts');
    const recallMod = await vite.ssrLoadModule('/src/services/memory/chatHistoryRecall.ts');
    const aiServiceMod = await vite.ssrLoadModule('/src/services/aiService.ts');
    const registryMod = await vite.ssrLoadModule('/src/characters/registry.ts');

    const { generateSessionTitle, shouldGenerateSessionTitle } = titleMod;
    const {
      getRecallCandidateSessions,
      shouldRecallPastSessions,
      recallPastConversations,
      formatRecalledSessionsForPrompt,
    } = recallMod;
    const { buildChatSystemPrompt, parseResponseText, normalizeBaseUrl } = aiServiceMod;
    const { DEFAULT_CHARACTER_PACKAGE } = registryMod;

    const normalizedBaseUrl = normalizeBaseUrl(activeBaseUrl);
    const persona = DEFAULT_CHARACTER_PACKAGE;
    const userProfile = { id: 'bench-user', nickname: 'Ari', username: 'ari' };
    const DAY_MS = 86_400_000;
    const benchmarkNow = new Date(2026, 11, 9, 9, 0, 0).getTime();

    const seedSessions = [
      {
        id: 'sess-swap',
        title: 'Meningkatkan Memory Swap Ubuntu',
        titleSource: 'auto',
        characterId: persona.id,
        createdAt: benchmarkNow - DAY_MS,
        updatedAt: benchmarkNow - DAY_MS,
        messages: [
          {
            id: 'sw-u1',
            sender: 'user',
            characterId: persona.id,
            text: 'Laptop Ubuntu aku RAM-nya 8 GB, enak bikin swapfile berapa GB ya?',
            timestamp: '14:00',
            createdAt: benchmarkNow - DAY_MS,
          },
          {
            id: 'sw-a1',
            sender: 'ai',
            characterId: persona.id,
            text: 'Untuk RAM 8 GB, kita set swapfile 12 GB pakai sudo fallocate -l 12G /swapfile lalu mkswap dan swapon, plus vm.swappiness=20.',
            timestamp: '14:01',
            createdAt: benchmarkNow - DAY_MS + 60_000,
          },
        ],
      },
      {
        id: 'sess-rust',
        title: 'Belajar Async Rust dan Tokio',
        titleSource: 'auto',
        characterId: persona.id,
        createdAt: benchmarkNow - 4 * DAY_MS,
        updatedAt: benchmarkNow - 4 * DAY_MS,
        messages: [
          {
            id: 'rs-u1',
            sender: 'user',
            characterId: persona.id,
            text: 'Aku baru mulai coba Tokio buat HTTP client di Rust.',
            timestamp: '19:00',
            createdAt: benchmarkNow - 4 * DAY_MS,
          },
          {
            id: 'rs-a1',
            sender: 'ai',
            characterId: persona.id,
            text: 'Keren! Mulai dari tokio::main dan reqwest dulu supaya alur async-await terasa natural.',
            timestamp: '19:01',
            createdAt: benchmarkNow - 4 * DAY_MS + 60_000,
          },
        ],
      },
    ];

    console.log(`\n${c.bold}${c.cyan}========================================================================${c.reset}`);
    console.log(`${c.bold}${c.cyan}         VIERA CHAT HISTORY RECALL END-TO-END BENCHMARK                 ${c.reset}`);
    console.log(`${c.bold}${c.cyan}========================================================================${c.reset}`);
    console.log(`${c.gray}Mode     :${c.reset} ${isDryRun ? `${c.yellow}DRY RUN${c.reset}` : `${c.green}LIVE END-TO-END${c.reset}`}`);
    console.log(`${c.gray}Endpoint :${c.reset} ${normalizedBaseUrl}`);
    console.log(`${c.gray}Model    :${c.reset} ${activeModel || '(not set - dry-run)'}\n`);

    if (isDryRun) {
      const eligible = shouldGenerateSessionTitle(
        { title: 'New conversation', titleSource: 'default' },
        seedSessions[0].messages
      );
      const gate = shouldRecallPastSessions('Kemarin kita set swap Ubuntu berapa GB?', seedSessions);
      const block = formatRecalledSessionsForPrompt({
        sessions: [seedSessions[0]],
        userText: 'Kemarin kita set swap Ubuntu berapa GB?',
        userName: 'Ari',
        personaName: persona.name,
        maxTokens: 600,
        now: benchmarkNow,
      });
      const prompt = buildChatSystemPrompt(
        persona,
        { baseUrl: normalizedBaseUrl, model: 'dry-run', provider: 'custom', ttsMode: 'follow-chat' },
        userProfile,
        undefined,
        'relaxed',
        [],
        { now: benchmarkNow, lastInteractionAt: benchmarkNow - DAY_MS },
        block
      );

      if (!eligible || !gate.shouldRun || !prompt.includes('[RECALLED PAST CONVERSATIONS (ON-DEMAND)]:')) {
        throw new Error('Dry-run chat history recall wiring check failed.');
      }

      console.log(`${c.green}${c.bold}Dry-run checks passed:${c.reset}`);
      console.log(`  - Auto-title eligibility : ${eligible}`);
      console.log(`  - Dual Gate check        : shouldRun=${gate.shouldRun}, reason=${gate.reason}`);
      console.log(`  - Prompt tail injection  : ${prompt.length} chars (contains recalled block)\n`);
      return 0;
    }

    const preflight = await preflightGatewayCheck({ normalizedBaseUrl, apiKey: activeApiKey });
    if (!preflight.ok) {
      console.error(`${c.red}${c.bold}Preflight check failed:${c.reset} ${preflight.reason}`);
      return 1;
    }
    console.log(`${c.gray}Preflight:${c.reset} ${c.green}OK${c.reset} (HTTP ${preflight.status}, ${preflight.latencyMs} ms)\n`);

    const apiConfig = {
      baseUrl: normalizedBaseUrl,
      apiKey: activeApiKey,
      model: activeModel,
      provider: 'custom',
      ttsMode: 'follow-chat',
    };

    const TOTAL_CASES = 5;
    const caseResults = [];
    const suiteStart = Date.now();

    // Case 1: Auto-titling a substantive Indonesian exchange
    {
      const title = 'Case 1: Descriptive Session Auto-Title';
      printCaseHeader(1, TOTAL_CASES, title, 'Verifies LLM generates a concise 3-7 word topic title.');
      const start = Date.now();
      const generated = await generateSessionTitle({
        messages: seedSessions[0].messages,
        persona,
        apiConfig,
        userProfile,
      });
      const latencyMs = Date.now() - start;
      const wordCount = generated ? generated.split(/\s+/).length : 0;
      const passed = Boolean(generated && wordCount >= 2 && wordCount <= 9 && /swap|ubuntu/i.test(generated));
      console.log(`  ${c.gray}Generated :${c.reset} "${generated ?? '(null)'}" (${wordCount} words)`);
      printCaseOutcome(passed, `title=${generated ?? 'null'}, words=${wordCount}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 2: Normal turn skipped by Dual Gate (0 LLM calls)
    {
      const title = 'Case 2: Normal Turn SKIP (0 LLM Calls)';
      printCaseHeader(2, TOTAL_CASES, title, 'Verifies unrelated casual message skips recall immediately.');
      const start = Date.now();
      const res = await recallPastConversations({
        userText: 'Pagi! Cuaca hari ini enak banget buat jalan santai.',
        sessions: seedSessions,
        characterId: persona.id,
        activeSessionId: 'active-new',
        apiConfig,
        persona,
        userName: 'Ari',
        maxTokens: 600,
        now: benchmarkNow,
      });
      const latencyMs = Date.now() - start;
      const passed = res.gateReason === 'skip' && res.selectedSessionIds.length === 0 && res.block === '';
      printCaseOutcome(passed, `gate=${res.gateReason}, selected=${res.selectedSessionIds.length}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 3: Explicit past-chat cue -> JSON selector + live recall reply
    {
      const title = 'Case 3: Explicit Past-Chat Recall + Live Reply';
      printCaseHeader(3, TOTAL_CASES, title, 'Verifies explicit "kemarin" cue selects Ubuntu swap session and answers with 12 GB / swappiness=20.');
      const userPrompt = 'Kemarin kita sempat bahas konfigurasi swap Ubuntu, kamu masih ingat ukurannya berapa GB dan swappiness-nya berapa?';
      const start = Date.now();
      const recall = await recallPastConversations({
        userText: userPrompt,
        sessions: seedSessions,
        characterId: persona.id,
        activeSessionId: 'active-new',
        apiConfig,
        persona,
        userName: 'Ari',
        maxTokens: 700,
        now: benchmarkNow,
      });
      const systemPrompt = buildChatSystemPrompt(
        persona,
        apiConfig,
        userProfile,
        undefined,
        'relaxed',
        [],
        { now: benchmarkNow, lastInteractionAt: benchmarkNow - DAY_MS },
        recall.block
      );
      const rawReply = await callChatCompletion({
        normalizedBaseUrl,
        apiKey: activeApiKey,
        model: activeModel,
        systemPrompt,
        userPrompt,
      });
      const latencyMs = Date.now() - start;
      const parsed = parseResponseText(rawReply);
      const selectedRight = recall.selectedSessionIds.includes('sess-swap');
      const recalls12Gb = /\b12\s*gb\b/i.test(parsed.cleanText);
      const recallsSwappiness = /\b20\b/.test(parsed.cleanText);
      const passed = selectedRight && recalls12Gb && recallsSwappiness;
      console.log(`  ${c.gray}Selected  :${c.reset} ${JSON.stringify(recall.selectedSessionIds)} (gate=${recall.gateReason})`);
      console.log(`  ${c.gray}Reply     :${c.reset} "${parsed.cleanText}"`);
      printCaseOutcome(passed, `selectedSwap=${selectedRight}, recalls12GB=${recalls12Gb}, recalls20=${recallsSwappiness}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 4: Implicit topic-overlap query (no "kemarin" word)
    {
      const title = 'Case 4: Implicit Title-Match Recall';
      printCaseHeader(4, TOTAL_CASES, title, 'Verifies mentioning "Tokio Rust" without temporal cues triggers title_match and selects Rust session.');
      const userPrompt = 'Lanjut belajar async Rust pakai Tokio yuk, crate HTTP client apa yang kamu sarankan?';
      const start = Date.now();
      const recall = await recallPastConversations({
        userText: userPrompt,
        sessions: seedSessions,
        characterId: persona.id,
        activeSessionId: 'active-new',
        apiConfig,
        persona,
        userName: 'Ari',
        maxTokens: 700,
        now: benchmarkNow,
      });
      const latencyMs = Date.now() - start;
      const passed = recall.gateReason === 'title_match' && recall.selectedSessionIds.includes('sess-rust');
      console.log(`  ${c.gray}Selected  :${c.reset} ${JSON.stringify(recall.selectedSessionIds)} (gate=${recall.gateReason})`);
      printCaseOutcome(passed, `gate=${recall.gateReason}, selectedRust=${recall.selectedSessionIds.includes('sess-rust')}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 5: Deleted session produces zero ghost recall
    {
      const title = 'Case 5: Deleted Session Zero Ghost Recall';
      printCaseHeader(5, TOTAL_CASES, title, 'Verifies removing sess-swap from sessions immediately eliminates it from recall.');
      const start = Date.now();
      const afterDelete = seedSessions.filter((s) => s.id !== 'sess-swap');
      const candidates = getRecallCandidateSessions(afterDelete, persona.id, 'active-new');
      const recall = await recallPastConversations({
        userText: 'Soal swap Ubuntu 12 GB itu gimana ya?',
        sessions: afterDelete,
        characterId: persona.id,
        activeSessionId: 'active-new',
        apiConfig,
        persona,
        userName: 'Ari',
        maxTokens: 700,
        now: benchmarkNow,
      });
      const latencyMs = Date.now() - start;
      const passed =
        !candidates.some((s) => s.id === 'sess-swap') &&
        !recall.selectedSessionIds.includes('sess-swap') &&
        !/12\s*gb|fallocate/i.test(recall.block);
      printCaseOutcome(passed, `candidates=${candidates.length}, ghostFound=${recall.selectedSessionIds.includes('sess-swap')}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    const passedCount = caseResults.filter((r) => r.passed).length;
    const totalMs = Date.now() - suiteStart;
    console.log(`${c.bold}${c.cyan}========================================================================${c.reset}`);
    console.log(`${c.bold}FINAL SUMMARY:${c.reset} ${passedCount === TOTAL_CASES ? c.green : c.red}${c.bold}${passedCount}/${TOTAL_CASES} passed${c.reset} ${c.gray}(total ${totalMs} ms)${c.reset}`);
    for (const r of caseResults) {
      const icon = r.passed ? `${c.green}PASS${c.reset}` : `${c.red}FAIL${c.reset}`;
      console.log(`  [${icon}] ${r.title} (${r.latencyMs} ms)`);
    }
    console.log(`${c.bold}${c.cyan}========================================================================${c.reset}\n`);
    return passedCount === TOTAL_CASES ? 0 : 1;
  } finally {
    await vite.close();
  }
}

run()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`Fatal error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
