import { describe, it, expect } from 'vitest';
import { buildSummary, isWeak, type SummaryInput } from './summary';
import { createWordState } from '../srs';

const now = new Date(2026, 11, 19, 18, 3).getTime();
const W = (id: number, es: string, pos = 'noun') => ({ id, lemma: es, es, en: 'en-' + es, pos, order: id });

function input(over: Partial<SummaryInput> = {}): SummaryInput {
  return {
    now,
    words: [W(1, 'tener', 'verb'), W(2, 'casa'), W(3, 'perro'), W(4, 'gato'), W(5, 'sol')],
    wordStates: [],
    sentences: [{ id: 's1', stage: 1, grammar: 'present' }],
    sentenceStates: [],
    conjugationStates: [],
    sessionLog: [],
    mistakes: [],
    handled: [],
    ...over,
  };
}
const st = (id: number, over: Record<string, unknown>) => ({ ...createWordState(id, 0), introduced: true, ...over });

describe('isWeak', () => {
  it('detects the three weak conditions', () => {
    expect(isWeak(st(1, { lapses: 2 }))).toBe(true);
    expect(isWeak(st(1, { history: ['good', 'again'] }))).toBe(true);
    expect(isWeak(st(1, { reps: 3, interval: 2 }))).toBe(true);
    expect(isWeak(st(1, { reps: 3, interval: 5, history: ['good'] }))).toBe(false);
  });
});

describe('buildSummary', () => {
  const md = buildSummary(
    input({
      wordStates: [
        st(1, { lapses: 3, reps: 5, interval: 1 }),
        st(2, { interval: 30, reps: 4, history: ['good'] }),
        st(3, { interval: 5, reps: 2, history: ['good'] }),
      ],
      conjugationStates: [
        { id: 'tener|present', seen: 2, perfect: 1, lastSeen: 1, lastScore: 0.5 },
        { id: 'ir|present', seen: 1, perfect: 1, lastSeen: 1, lastScore: 1 },
      ],
      sentenceStates: [{ id: 's1', seen: 1, correct: 1, lastSeen: 1, userAccepted: [] }],
      sessionLog: [{ completedAt: now - 1000, newWords: 1, correct: 1, total: 1 }],
      mistakes: [{ at: now, kind: 'word', itemKey: '2', prompt: 'house', given: 'caza', expected: 'la casa', outcome: 'wrong' }],
      handled: [{ key: 'tener|t', lemma: 'tener', reason: 'weak', at: 't', handledAt: now }],
    }),
  );

  it('has all sections and header numbers', () => {
    for (const h of ['## Known words by status', '### Weak (1)', '### Learning (1)', '### Mastered (1)', '## Verbs & tenses', '## Recent mistakes', '## Up next', '## Tutor review requests handled']) {
      expect(md).toContain(h);
    }
    expect(md).toContain('3 introduced, 1 mastered');
    expect(md).toContain('5 total');
    expect(md.indexOf('### Weak')).toBeLessThan(md.indexOf('### Mastered'));
  });

  it('lists words with pos tags, weak verb tables and next words', () => {
    expect(md).toContain('- tener — en-tener (verb)');
    expect(md).toContain('Present: 2 verb tables practised, 2 perfect');
    expect(md).toContain('Weak tables: tener');
    expect(md).toContain('Highest sentence stage unlocked: 1 (Present)');
    expect(md).toContain('- gato — en-gato (noun)');
    expect(md).toContain('2026-12-19 · word · house → typed "caza" · correct "la casa"');
    expect(md).toContain('- tener — weak');
  });
});
