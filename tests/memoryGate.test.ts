import { describe, expect, it } from 'vitest';
import { shouldEvaluateTurnForMemory } from '../src/services/memory/memoryGate';

describe('shouldEvaluateTurnForMemory', () => {
  describe('structural skipping', () => {
    it('skips empty and whitespace-only user messages', () => {
      const emptyCases = ['', '   ', '\n\t  '];
      for (const userText of emptyCases) {
        expect(shouldEvaluateTurnForMemory({ userText })).toEqual({
          shouldRun: false,
          reason: 'skip',
        });
      }

      expect(
        shouldEvaluateTurnForMemory({
          userText: '   ',
          assistantText: 'Halo! Ada yang bisa kubantu hari ini?',
        })
      ).toEqual({
        shouldRun: false,
        reason: 'skip',
      });
    });

    it('skips punctuation-only, symbol-only, and emoji-only messages', () => {
      const structuralSkipCases = [
        '???',
        '...',
        '!?!?',
        '... — !?',
        '😀',
        '😂😂😂',
        '👍 🔥 🎉',
        '✨!?',
      ];
      for (const userText of structuralSkipCases) {
        expect(shouldEvaluateTurnForMemory({ userText })).toEqual({
          shouldRun: false,
          reason: 'skip',
        });
      }
    });

    it('skips when both userText and recentUncheckedUserTexts are empty or punctuation/emoji-only', () => {
      expect(
        shouldEvaluateTurnForMemory({
          userText: '???',
          recentUncheckedUserTexts: ['', '   ', '😂😂', '...'],
        })
      ).toEqual({
        shouldRun: false,
        reason: 'skip',
      });
    });
  });

  describe('LLM self-gating delegation', () => {
    it('runs on short durable facts in any language without keyword regexes', () => {
      const shortFactCases = [
        'Ultahku 9 Des',
        'Pindah Bandung',
        'Call me Kai',
        '私は猫が好き',
        'Bisa Rust',
        'Ingat ya aku alergi udang',
        'Lupakan soal game itu',
        '猫が好きって覚えておいて',
        'レンって呼んで',
      ];
      for (const userText of shortFactCases) {
        expect(shouldEvaluateTurnForMemory({ userText })).toEqual({
          shouldRun: true,
          reason: 'substantive',
        });
      }
    });

    it('runs on ordinary and phatic turns so the extractor LLM self-gates', () => {
      const ordinaryTurnCases = [
        'Oke',
        'What time is it?',
        'Halo',
        'haha',
        'wkwkwkwk',
        'makasih',
        'thanks!',
        'おはよう',
        'ありがとう',
        'Coba cek lagi',
      ];
      for (const userText of ordinaryTurnCases) {
        expect(shouldEvaluateTurnForMemory({ userText })).toEqual({
          shouldRun: true,
          reason: 'substantive',
        });
      }
    });

    it('runs on text mixed with emojis or punctuation and on numeric facts', () => {
      const mixedCases = ['ok 👍', 'Bisa Rust!', '42'];
      for (const userText of mixedCases) {
        expect(shouldEvaluateTurnForMemory({ userText })).toEqual({
          shouldRun: true,
          reason: 'substantive',
        });
      }
    });
  });

  describe('recentUncheckedUserTexts handling', () => {
    it('runs when current userText is empty or emoji-only but an unchecked turn has real text', () => {
      expect(
        shouldEvaluateTurnForMemory({
          userText: '',
          recentUncheckedUserTexts: ['Ultahku 9 Des'],
        })
      ).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });

      expect(
        shouldEvaluateTurnForMemory({
          userText: '   ',
          recentUncheckedUserTexts: ['???', 'Pindah Bandung'],
        })
      ).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });

      expect(
        shouldEvaluateTurnForMemory({
          userText: '😂😂😂',
          recentUncheckedUserTexts: ['Call me Kai'],
        })
      ).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });

      expect(
        shouldEvaluateTurnForMemory({
          userText: '👍',
          recentUncheckedUserTexts: ['', '   ', '私は猫が好き'],
        })
      ).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });
    });
  });
});
