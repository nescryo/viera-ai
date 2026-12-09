#!/usr/bin/env node

/**
 * Viera Chat History Recall End-to-End Benchmark
 *
 * Exercises the live LLM-native Title-Indexed Cross-Session Chat History Recall pipeline
 * (LLM self-gated auto-titling -> compact title index -> single-hop `recall_past_chat` tool
 * with automatic selector fallback -> live reply) against the OpenAI-compatible benchmark
 * endpoint configured via BENCHMARK_* in .env.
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
  if (normalizedBaseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://viera.app';
    headers['X-Title'] = 'Viera History Recall Benchmark';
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
      buildPastSessionsIndexPromptBlock,
      buildRecallPastChatTool,
      executeRecallPastChatTool,
      mergeRecallToolArguments,
      recallPastConversations,
      formatRecalledSessionsForPrompt,
    } = recallMod;
    const {
      buildChatSystemPrompt,
      parseResponseText,
      normalizeBaseUrl,
      sendStreamingChatMessage,
    } = aiServiceMod;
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
      const candidates = getRecallCandidateSessions(seedSessions, persona.id, 'active-new');
      const catalog = buildPastSessionsIndexPromptBlock({
        candidates,
        userName: 'Ari',
        maxTokens: 500,
        now: benchmarkNow,
      });
      const toolExec = executeRecallPastChatTool({
        rawArguments: '{"sessionIds":["s1"]}',
        index: catalog.index,
        candidates,
        userText: 'Kemarin kita set swap Ubuntu berapa GB?',
        userName: 'Ari',
        personaName: persona.name,
        maxTokens: 600,
        now: benchmarkNow,
      });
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
        undefined,
        catalog.block
      );

      if (
        !eligible ||
        !catalog.block.includes('[PAST CONVERSATIONS INDEX (TITLES ONLY)]:') ||
        !toolExec.selectedSessionIds.includes('sess-swap') ||
        !block.includes('[RECALLED MEMORIES FROM EARLIER CONVERSATIONS WITH ARI]:') ||
        !prompt.includes('[PAST CONVERSATIONS INDEX (TITLES ONLY)]:')
      ) {
        throw new Error('Dry-run chat history recall wiring check failed.');
      }

      console.log(`${c.green}${c.bold}Dry-run checks passed:${c.reset}`);
      console.log(`  - Auto-title eligibility : ${eligible}`);
      console.log(`  - Tool index sessions    : ${catalog.index.includedSessions.length}`);
      console.log(`  - Local tool execution   : selected=${JSON.stringify(toolExec.selectedSessionIds)}`);
      console.log(`  - Prompt tail injection  : ${prompt.length} chars (contains index block)\n`);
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

    const runChatTurnWithRecall = async (userPrompt, sessions) => {
      const candidates = getRecallCandidateSessions(sessions, persona.id, 'active-new');
      const catalog = buildPastSessionsIndexPromptBlock({
        candidates,
        userName: 'Ari',
        maxTokens: 500,
        now: benchmarkNow,
      });
      const recalledIds = [];
      let recalledBlock = '';
      let usedFallback = false;

      const pastConversationRecall = catalog.block
        ? {
            indexPromptBlock: catalog.block,
            tool: buildRecallPastChatTool(),
            executeTool: (rawArgs) => {
              const executed = executeRecallPastChatTool({
                rawArguments: rawArgs,
                index: catalog.index,
                candidates,
                userText: userPrompt,
                userName: 'Ari',
                personaName: persona.name,
                maxTokens: 700,
                now: benchmarkNow,
              });
              recalledIds.push(...executed.selectedSessionIds);
              if (executed.formattedBlock) recalledBlock = executed.formattedBlock;
              return executed;
            },
            mergeToolArguments: (rawArgumentsList) =>
              mergeRecallToolArguments(
                rawArgumentsList,
                catalog.index.shortIdToRealId,
                catalog.index.realIdToShortId
              ),
            resolveFallbackBlock: async (signal) => {
              usedFallback = true;
              const res = await recallPastConversations({
                userText: userPrompt,
                sessions,
                characterId: persona.id,
                activeSessionId: 'active-new',
                apiConfig,
                persona,
                userName: 'Ari',
                maxTokens: 700,
                now: benchmarkNow,
                signal,
              });
              recalledIds.push(...res.selectedSessionIds);
              recalledBlock = res.block;
              return res.block;
            },
          }
        : undefined;

      const messages = [
        {
          id: `u-${Date.now()}`,
          sender: 'user',
          characterId: persona.id,
          text: userPrompt,
          timestamp: '09:00',
          createdAt: benchmarkNow,
        },
      ];

      let rawReply = '';
      let streamErr = null;
      await sendStreamingChatMessage(
        messages,
        persona,
        apiConfig,
        () => {},
        (fullText) => {
          rawReply = fullText;
        },
        (err) => {
          streamErr = err;
        },
        userProfile,
        undefined,
        'relaxed',
        0,
        [],
        { now: benchmarkNow, lastInteractionAt: benchmarkNow - DAY_MS },
        undefined,
        { pastConversationRecall }
      );
      if (streamErr) throw streamErr;

      return {
        rawReply,
        parsed: parseResponseText(rawReply),
        recalledIds,
        recalledBlock,
        usedFallback,
      };
    };

    const TOTAL_CASES = 6;
    const caseResults = [];
    const suiteStart = Date.now();

    // Case 1: Auto-titling (substantive topic vs greeting returning NONE)
    {
      const title = 'Case 1: LLM Self-Gated Auto-Title (Topic vs NONE)';
      printCaseHeader(1, TOTAL_CASES, title, 'Verifies LLM returns a concise topic title for Ubuntu swap and null (NONE) for a pure greeting.');
      const start = Date.now();
      const [generated, greetingTitle] = await Promise.all([
        generateSessionTitle({
          messages: seedSessions[0].messages,
          persona,
          apiConfig,
          userProfile,
        }),
        generateSessionTitle({
          messages: [
            { sender: 'user', text: 'Halo pagi!' },
            { sender: 'ai', text: 'Pagi juga Ari! Ada yang bisa kubantu hari ini?' },
          ],
          persona,
          apiConfig,
          userProfile,
        }),
      ]);
      const latencyMs = Date.now() - start;
      const wordCount = generated ? generated.split(/\s+/).length : 0;
      const passed =
        Boolean(generated && wordCount >= 2 && wordCount <= 9 && /swap|ubuntu/i.test(generated)) &&
        greetingTitle === null;
      console.log(`  ${c.gray}Topic     :${c.reset} "${generated ?? '(null)'}" (${wordCount} words)`);
      console.log(`  ${c.gray}Greeting  :${c.reset} ${greetingTitle === null ? 'null (NONE)' : `"${greetingTitle}"`}`);
      printCaseOutcome(passed, `topic=${generated ?? 'null'}, greetingSkipped=${greetingTitle === null}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 2: Normal casual turn skips recall tool (single LLM call)
    {
      const title = 'Case 2: Normal Casual Turn (0 Recall Calls)';
      printCaseHeader(2, TOTAL_CASES, title, 'Verifies unrelated casual chat replies directly without calling recall_past_chat.');
      const start = Date.now();
      const res = await runChatTurnWithRecall(
        'Pagi! Cuaca hari ini enak banget buat jalan santai.',
        seedSessions
      );
      const latencyMs = Date.now() - start;
      const passed = res.recalledIds.length === 0 && res.parsed.cleanText.length > 0;
      console.log(`  ${c.gray}Recalled  :${c.reset} ${JSON.stringify(res.recalledIds)} (fallback=${res.usedFallback})`);
      console.log(`  ${c.gray}Reply     :${c.reset} "${res.parsed.cleanText}"`);
      printCaseOutcome(passed, `recalled=${res.recalledIds.length}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 3: False-positive temporal cue ("kemarin" about unrelated daily life)
    {
      const title = 'Case 3: Casual "Kemarin" Story (No False-Positive Recall)';
      printCaseHeader(3, TOTAL_CASES, title, 'Verifies mentioning "kemarin" in an unrelated story does NOT recall yesterday\'s Ubuntu swap session.');
      const start = Date.now();
      const res = await runChatTurnWithRecall(
        'Kemarin aku habis makan bakso pedas banget sampai keringetan!',
        seedSessions
      );
      const latencyMs = Date.now() - start;
      const passed = !res.recalledIds.includes('sess-swap') && !/swap|ubuntu|fallocate/i.test(res.parsed.cleanText);
      console.log(`  ${c.gray}Recalled  :${c.reset} ${JSON.stringify(res.recalledIds)} (fallback=${res.usedFallback})`);
      console.log(`  ${c.gray}Reply     :${c.reset} "${res.parsed.cleanText}"`);
      printCaseOutcome(passed, `falsePositive=${res.recalledIds.includes('sess-swap')}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 4: Natural past-chat recall + exact details
    {
      const title = 'Case 4: Past-Chat Recall + Live Exact Reply';
      printCaseHeader(4, TOTAL_CASES, title, 'Verifies recalling Ubuntu swap session and answering with 12 GB and swappiness=20.');
      const start = Date.now();
      const res = await runChatTurnWithRecall(
        'Kemarin kita sempat bahas konfigurasi swap Ubuntu, kamu masih ingat ukurannya berapa GB dan swappiness-nya berapa?',
        seedSessions
      );
      const latencyMs = Date.now() - start;
      const selectedRight = res.recalledIds.includes('sess-swap');
      const recalls12Gb = /\b12\s*gb\b/i.test(res.parsed.cleanText);
      const recallsSwappiness = /\b20\b/.test(res.parsed.cleanText);
      const passed = selectedRight && recalls12Gb && recallsSwappiness;
      console.log(`  ${c.gray}Recalled  :${c.reset} ${JSON.stringify(res.recalledIds)} (fallback=${res.usedFallback})`);
      console.log(`  ${c.gray}Reply     :${c.reset} "${res.parsed.cleanText}"`);
      printCaseOutcome(passed, `selectedSwap=${selectedRight}, recalls12GB=${recalls12Gb}, recalls20=${recallsSwappiness}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 5: Implicit single-entity recall (no temporal cue, only "Tokio")
    {
      const title = 'Case 5: Implicit Single-Entity Recall + Live Reply';
      printCaseHeader(5, TOTAL_CASES, title, 'Verifies mentioning only "Tokio" without temporal words recalls the Rust session and reqwest.');
      const start = Date.now();
      const res = await runChatTurnWithRecall(
        'Crate HTTP client buat Tokio yang sempat kita obrolin itu namanya apa ya?',
        seedSessions
      );
      const latencyMs = Date.now() - start;
      const selectedRust = res.recalledIds.includes('sess-rust');
      const recallsReqwest = /\breqwest\b/i.test(res.parsed.cleanText);
      const passed = selectedRust && recallsReqwest;
      console.log(`  ${c.gray}Recalled  :${c.reset} ${JSON.stringify(res.recalledIds)} (fallback=${res.usedFallback})`);
      console.log(`  ${c.gray}Reply     :${c.reset} "${res.parsed.cleanText}"`);
      printCaseOutcome(passed, `selectedRust=${selectedRust}, recallsReqwest=${recallsReqwest}`, latencyMs);
      caseResults.push({ title, passed, latencyMs });
    }

    // Case 6: Deleted session produces zero ghost recall
    {
      const title = 'Case 6: Deleted Session Zero Ghost Recall';
      printCaseHeader(6, TOTAL_CASES, title, 'Verifies removing sess-swap from sessions immediately eliminates it from recall.');
      const start = Date.now();
      const afterDelete = seedSessions.filter((s) => s.id !== 'sess-swap');
      const candidates = getRecallCandidateSessions(afterDelete, persona.id, 'active-new');
      const res = await runChatTurnWithRecall(
        'Soal swap Ubuntu 12 GB itu gimana ya?',
        afterDelete
      );
      const latencyMs = Date.now() - start;
      const passed =
        !candidates.some((s) => s.id === 'sess-swap') &&
        !res.recalledIds.includes('sess-swap') &&
        !/fallocate/i.test(res.recalledBlock);
      printCaseOutcome(passed, `candidates=${candidates.length}, ghostFound=${res.recalledIds.includes('sess-swap')}`, latencyMs);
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
