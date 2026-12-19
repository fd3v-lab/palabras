// Generates summary.md for an AI tutor. Pure: all data is passed in.
import type { WordState } from '../srs';
import { isMastered } from '../srs';
import type { SentenceState } from '../sentences';
import type { ConjugationState } from '../conjugationDrill';
import type { MistakeEntry, SessionLogEntry } from '../db';
import { computeStreak } from '../session';
import { TENSE_INFO } from '../conjugationDrill';
import type { HandledRequest } from './merge';

export interface SummaryWord {
  id: number;
  lemma: string;
  es: string;
  en: string;
  pos: string;
  order: number;
}

export interface SummarySentence {
  id: string;
  stage: number;
  grammar: string;
}

export interface SummaryInput {
  now: number;
  words: SummaryWord[]; // any order
  wordStates: WordState[];
  sentences: SummarySentence[];
  sentenceStates: SentenceState[];
  conjugationStates: ConjugationState[];
  sessionLog: SessionLogEntry[];
  mistakes: MistakeEntry[];
  handled: HandledRequest[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const pad = (n: number) => String(n).padStart(2, '0');

export function fmtDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  return `${fmtDate(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function isWeak(s: WordState): boolean {
  return s.lapses >= 2 || s.history[s.history.length - 1] === 'again' || (s.reps >= 3 && s.interval < 3);
}

function tenseName(t: string): string {
  return (TENSE_INFO as Record<string, { label: string }>)[t]?.label ?? t;
}

function wordLine(w: SummaryWord): string {
  return `- ${w.es} — ${w.en}${w.pos === 'verb' || w.pos === 'noun' ? ` (${w.pos})` : ''}`;
}

/** Sentence stage unlocked: lowest stage with < 15 sentences answered correctly. */
function unlockedStage(sentences: SummarySentence[], states: Map<string, SentenceState>): number {
  const stages = [...new Set(sentences.map((s) => s.stage))].sort((a, b) => a - b);
  if (stages.length === 0) return 1;
  for (const stage of stages) {
    const correct = sentences.filter((s) => s.stage === stage && (states.get(s.id)?.correct ?? 0) > 0).length;
    if (correct < 15) return stage;
  }
  return stages[stages.length - 1];
}

export function buildSummary(input: SummaryInput): string {
  const { now } = input;
  const states = new Map(input.wordStates.map((s) => [s.id, s]));
  const ordered = [...input.words].sort((a, b) => a.order - b.order || a.id - b.id);

  const weak: SummaryWord[] = [];
  const learning: SummaryWord[] = [];
  const mastered: SummaryWord[] = [];
  for (const w of ordered) {
    const s = states.get(w.id);
    if (!s?.introduced) continue;
    if (isWeak(s)) weak.push(w);
    else if (isMastered(s)) mastered.push(w);
    else learning.push(w);
  }
  const introduced = weak.length + learning.length + mastered.length;
  const masteredCount = input.wordStates.filter((s) => s.introduced && isMastered(s)).length;
  const notIntroduced = ordered.filter((w) => !states.get(w.id)?.introduced);
  const streak = computeStreak(input.sessionLog.map((s) => s.completedAt), now);
  const sessions7 = input.sessionLog.filter((s) => s.completedAt >= now - 7 * MS_PER_DAY).length;

  const out: string[] = [];
  out.push('# Palabras progress summary', '');
  out.push(`Generated: ${fmtDateTime(now)}`);
  out.push(
    `Words: ${introduced} introduced, ${masteredCount} mastered (interval >= 21 days), ${input.words.length} total. Streak: ${streak} day(s). Sessions in last 7 days: ${sessions7}.`,
  );
  const next = notIntroduced[0];
  out.push(
    next
      ? `Learn-order position: ${ordered.length - notIntroduced.length} of ${ordered.length} words passed; next new word is "${next.es}" (order ${next.order}).`
      : 'Learn-order position: all words introduced.',
  );
  out.push('');

  out.push('## Known words by status', '');
  out.push(`### Weak (${weak.length}) — lapses >= 2, last grade "again", or interval < 3 days after >= 3 reps`, '');
  out.push(...(weak.length ? weak.map(wordLine) : ['(none)']), '');
  out.push(`### Learning (${learning.length})`, '');
  out.push(...(learning.length ? learning.map(wordLine) : ['(none)']), '');
  out.push(`### Mastered (${mastered.length})`, '');
  out.push(...(mastered.length ? mastered.map(wordLine) : ['(none)']), '');

  // Verbs & tenses
  out.push('## Verbs & tenses', '');
  const sentenceById = new Map(input.sentences.map((s) => [s.id, s]));
  const sentStates = new Map(input.sentenceStates.map((s) => [s.id, s]));
  const byTense = new Map<string, { tables: number; perfect: number; weak: string[]; sentences: number }>();
  const slot = (t: string) => {
    let v = byTense.get(t);
    if (!v) byTense.set(t, (v = { tables: 0, perfect: 0, weak: [], sentences: 0 }));
    return v;
  };
  for (const c of input.conjugationStates) {
    if (c.seen <= 0) continue;
    const [lemma, tense] = c.id.split('|');
    const v = slot(tense);
    v.tables++;
    if (c.perfect > 0) v.perfect++;
    if (c.lastScore < 1) v.weak.push(lemma);
  }
  for (const st of input.sentenceStates) {
    if (st.seen <= 0) continue;
    const sent = sentenceById.get(st.id);
    if (sent) slot(sent.grammar).sentences++;
  }
  const knownTenses = Object.keys(TENSE_INFO);
  const tenses = [...byTense.keys()].sort((a, b) => knownTenses.indexOf(a) - knownTenses.indexOf(b));
  if (tenses.length === 0) out.push('(no conjugation or sentence practice yet)');
  for (const t of tenses) {
    const v = byTense.get(t)!;
    out.push(
      `- ${tenseName(t)}: ${v.tables} verb tables practised, ${v.perfect} perfect; ${v.sentences} sentences seen. Weak tables: ${v.weak.length ? [...new Set(v.weak)].sort().join(', ') : 'none'}`,
    );
  }
  const stage = unlockedStage(input.sentences, sentStates);
  const stageTenses = [...new Set(input.sentences.filter((s) => s.stage === stage).map((s) => tenseName(s.grammar)))];
  out.push('', `Highest sentence stage unlocked: ${stage}${stageTenses.length ? ` (${stageTenses.join(' / ')})` : ''}`, '');

  // Mistakes
  out.push('## Recent mistakes (latest 40)', '');
  const recent = [...input.mistakes].sort((a, b) => b.at - a.at).slice(0, 40);
  out.push(
    ...(recent.length
      ? recent.map((m) => `- ${fmtDate(m.at)} · ${m.kind} · ${m.prompt} → typed "${m.given}" · correct "${m.expected}"`)
      : ['(none)']),
    '',
  );

  out.push('## Up next (next 20 new words in learn order)', '');
  out.push(...(notIntroduced.length ? notIntroduced.slice(0, 20).map(wordLine) : ['(none)']), '');

  out.push('## Tutor review requests handled', '');
  const handled = [...input.handled].sort((a, b) => b.handledAt - a.handledAt);
  out.push(
    ...(handled.length
      ? handled.map((h) => `- ${h.lemma}${h.reason ? ` — ${h.reason}` : ''} (requested ${h.at}, applied ${fmtDate(h.handledAt)})`)
      : ['(none)']),
    '',
  );
  return out.join('\n');
}
