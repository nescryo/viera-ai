import { describe, expect, it } from 'vitest';
import { shouldEvaluateTurnForMemory } from '../src/services/memory/memoryGate';

describe('shouldEvaluateTurnForMemory', () => {
  describe('explicit cues (ID / EN / JA)', () => {
    it('triggers immediately on Indonesian explicit remember/forget/rename cues', () => {
      expect(shouldEvaluateTurnForMemory({ userText: 'Ingat ya aku alergi udang' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Jangan lupa panggil aku Raka' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Catat: aku lebih suka bahasa Indonesia' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Lupakan soal game itu' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Tolong hapus memori tentang kopi' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
    });

    it('triggers immediately on English explicit cues', () => {
      expect(shouldEvaluateTurnForMemory({ userText: 'Remember that I prefer dark mode' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: "Don't forget my cat's name is Mochi" })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Call me Kai' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Forget that I use Windows' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Keep in mind I am vegetarian' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Actually I moved to Tokyo' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
    });

    it('triggers immediately on Japanese explicit cues', () => {
      expect(shouldEvaluateTurnForMemory({ userText: '猫が好きって覚えておいて' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'さっきの話は忘れて' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'レンって呼んで' })).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
    });

    it('triggers when an explicit cue appears in recentUncheckedUserTexts', () => {
      expect(
        shouldEvaluateTurnForMemory({
          userText: 'oke',
          recentUncheckedUserTexts: ['Panggil aku Dino'],
        })
      ).toEqual({
        shouldRun: true,
        reason: 'explicit',
      });
    });
  });

  describe('phatic and short-turn skipping', () => {
    it('skips empty, punctuation-only, and purely phatic utterances', () => {
      const phaticCases = [
        '',
        '   ',
        '???',
        'ok',
        'oke!',
        'haha',
        'wkwkwkwk',
        'hahahahahahahahahahahahahaha',
        'makasih',
        'terima kasih banyak!',
        'thanks!',
        'hello',
        'おはよう',
        'ありがとう',
      ];
      for (const userText of phaticCases) {
        expect(shouldEvaluateTurnForMemory({ userText })).toEqual({
          shouldRun: false,
          reason: 'skip',
        });
      }
    });

    it('skips short non-personal utterances under 20 characters', () => {
      expect(shouldEvaluateTurnForMemory({ userText: 'What time is it?' })).toEqual({
        shouldRun: false,
        reason: 'skip',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'Coba cek lagi' })).toEqual({
        shouldRun: false,
        reason: 'skip',
      });
    });
  });

  describe('substantive turns', () => {
    it('runs on short turns when personal or preference cues are present', () => {
      expect(shouldEvaluateTurnForMemory({ userText: 'Aku suka kopi' })).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });
      expect(shouldEvaluateTurnForMemory({ userText: 'I like matcha' })).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });
      expect(shouldEvaluateTurnForMemory({ userText: '私は猫が好き' })).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });
    });

    it('runs on longer substantive messages', () => {
      expect(
        shouldEvaluateTurnForMemory({
          userText: 'Today we finished deploying the new TypeScript service for our team.',
        })
      ).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });
    });

    it('combines recentUncheckedUserTexts to detect substantive context', () => {
      expect(
        shouldEvaluateTurnForMemory({
          userText: 'about twelve years',
          recentUncheckedUserTexts: ['been playing piano'],
        })
      ).toEqual({
        shouldRun: true,
        reason: 'substantive',
      });
    });
  });
});
