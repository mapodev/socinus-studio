/** When the one box offers "Ask": an explicit keyword or something that reads like a question. */

const KEYWORD = /^(ask|frage|fragen|zapytaj|pytanie)\s*[:：]?\s+(.+)$/i;
const QUESTION_WORDS = new Set([
  'what', 'why', 'who', 'how', 'does', 'did', 'is', 'are', 'was', 'can', 'should', 'where', 'when', 'which',
  'was', 'warum', 'wer', 'wie', 'wieso', 'weshalb', 'ist', 'sind', 'gibt', 'kann', 'soll', 'darf', 'welche', 'welcher', 'wo', 'wann',
  'co', 'czy', 'dlaczego', 'kto', 'jak', 'gdzie', 'kiedy', 'który', 'która', 'jaki', 'jaka',
]);

export interface AskIntent {
  question: string;
  /** Typed with a keyword ("ask: …"): ranked first in the box. */
  explicit: boolean;
}

export function parseAsk(raw: string): AskIntent | null {
  const q = raw.trim();
  const keyword = KEYWORD.exec(q);
  if (keyword) {
    const question = keyword[2]!.trim();
    return question.length >= 3 ? { question, explicit: true } : null;
  }
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length < 3) return null;
  const first = words[0]!.toLowerCase();
  if (q.endsWith('?') || QUESTION_WORDS.has(first)) return { question: q, explicit: false };
  return null;
}
