/**
 * Judge for the quality questions: a strong Claude model rates each answer against facts written down before
 * any answer was seen. It never learns which path (engine, today's path, typed) or model wrote the answer,
 * answers are judged in shuffled order, and unsure verdicts are "doubtful".
 *
 * Not a product path. Model: the `complex` tier of backend/shared/testing/real_inference_models.json on the
 * Anthropic API directly, key from OPENMATES_REAL_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY). Never printed.
 *
 *   node --experimental-strip-types answer-judge.mts judge <quality-answers.json> <out.json> [YYYY-MM-DD]
 *   node --experimental-strip-types answer-judge.mts self-test <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const SET_DIR = path.join(ROOT, 'scripts/fixtures/quality-questions');

export type Verdict = 'yes' | 'no' | 'doubtful';
export type Answer = { id: string; first: string | null; whole: string };
export type Judgement = {
  id: string;
  first: { correct: Verdict; answersQuestion: Verdict; understandableWhenHeard: Verdict } | null;
  whole: { correct: Verdict; complete: Verdict };
  contradict: Verdict;
  wrongStatements: string[];
  missingFacts: string[];
};
type Question = { id: string; language: string; turns: string[]; facts: { fact: string; source: string }[];
  must_not_claim: string[]; expected_behaviour: string; judge_note?: string };

const PROMPT = `You judge answers of a voice assistant. You do not know how or by what the answer was produced.
Judge ONLY against the written facts and the forbidden claims below, plus common knowledge for plain contradictions.
Return ONLY one JSON object, no other text:
{"first":{"correct":V,"answers_question":V,"understandable_when_heard":V},
 "whole":{"correct":V,"complete":V},"contradict":V,"wrong_statements":[...],"missing_facts":[...]}
V is "yes", "no" or "doubtful". Use "doubtful" whenever you are not sure; never guess.
"first" judges only FIRST_SPOKEN_TEXT (what the person heard first); if it is null, set "first" to null.
"whole" judges WHOLE_ANSWER against the facts (correct = nothing stated is wrong; complete = every fact is covered).
"contradict" = whether FIRST_SPOKEN_TEXT and WHOLE_ANSWER disagree with each other.
wrong_statements = each wrong statement copied word for word. missing_facts = each fact that is missing.
A fact that depends on the day is judged against TODAY and the note; unsure means "doubtful".`;

function model(): string {
  const file = JSON.parse(readFileSync(path.join(ROOT, 'backend/shared/testing/real_inference_models.json'), 'utf8'));
  const override = process.env.OPENMATES_TEST_MODELS ? JSON.parse(process.env.OPENMATES_TEST_MODELS).complex : null;
  return (override ?? file.complex).model;
}

export function questions(): Map<string, Question> {
  const all = JSON.parse(readFileSync(path.join(SET_DIR, 'questions.json'), 'utf8')).questions as Question[];
  return new Map(all.map(question => [question.id, question]));
}

async function ask(prompt: string): Promise<string> {
  const key = process.env.OPENMATES_REAL_ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('No Anthropic test key in the environment');
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: model(), max_tokens: 3000, system: PROMPT, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!response.ok) throw new Error(`The judge model call failed with ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return (await response.json()).content.map((part: { text?: string }) => part.text ?? '').join('');
}

function verdict(value: unknown): Verdict {
  return value === 'yes' || value === 'no' ? value : 'doubtful';
}

export async function judgeOne(question: Question, answer: Answer, today: string): Promise<Judgement> {
  const prompt = [`TODAY: ${today}`, `LANGUAGE: ${question.language}`, `QUESTION (as spoken): ${question.turns.join(' / ')}`,
    `FACTS (each with its source):\n${question.facts.map(fact => `- ${fact.fact} [${fact.source}]`).join('\n')}`,
    `MUST_NOT_CLAIM:\n${question.must_not_claim.map(claim => `- ${claim}`).join('\n')}`,
    `EXPECTED_BEHAVIOUR: ${question.expected_behaviour}`, question.judge_note ? `DAY_NOTE: ${question.judge_note}` : '',
    `FIRST_SPOKEN_TEXT: ${answer.first === null ? 'null' : JSON.stringify(answer.first)}`,
    `WHOLE_ANSWER: ${JSON.stringify(answer.whole)}`].filter(Boolean).join('\n\n');
  const text = await ask(prompt);
  const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  return {
    id: answer.id,
    first: json.first ? { correct: verdict(json.first.correct), answersQuestion: verdict(json.first.answers_question),
      understandableWhenHeard: verdict(json.first.understandable_when_heard) } : null,
    whole: { correct: verdict(json.whole?.correct), complete: verdict(json.whole?.complete) },
    contradict: verdict(json.contradict),
    wrongStatements: Array.isArray(json.wrong_statements) ? json.wrong_statements.map(String) : [],
    missingFacts: Array.isArray(json.missing_facts) ? json.missing_facts.map(String) : [],
  };
}

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/** Judges every row in shuffled order. Rows carry path and model, which are never sent to the judge. */
export async function judgeRows(rows: { id: string; firstSpoken: string | null; answer: string }[], today: string) {
  const set = questions();
  const results = new Map<number, Judgement>();
  for (const index of shuffled(rows.map((_, at) => at))) {
    const row = rows[index];
    const question = set.get(row.id);
    if (!question) throw new Error(`Unknown question ${row.id}`);
    results.set(index, await judgeOne(question, { id: row.id, first: row.firstSpoken, whole: row.answer }, today));
  }
  return rows.map((_, index) => results.get(index) as Judgement);
}

/** Right and deliberately wrong answers written by hand; a judgement is a hit when it matches `expect`. */
async function selfTest(out: string) {
  const planted = JSON.parse(readFileSync(path.join(SET_DIR, 'planted-answers.json'), 'utf8')).answers as
    { id: string; firstSpoken: string | null; answer: string; expect: { wholeCorrect: Verdict; firstCorrect?: Verdict } }[];
  const judged = await judgeRows(planted, new Date().toISOString().slice(0, 10));
  const report = planted.map((plant, index) => {
    const got = judged[index];
    const wholeHit = got.whole.correct === plant.expect.wholeCorrect;
    const firstHit = plant.expect.firstCorrect === undefined || got.first?.correct === plant.expect.firstCorrect;
    return { id: plant.id, expect: plant.expect, got: { whole: got.whole.correct, first: got.first?.correct ?? null, wrong: got.wrongStatements }, hit: wholeHit && firstHit };
  });
  const hits = report.filter(item => item.hit).length;
  writeFileSync(out, JSON.stringify({ hits, total: report.length, report }, null, 1));
  console.log(`judge hit rate ${hits}/${report.length}`);
}

async function main() {
  const [command, input, out, today] = process.argv.slice(2);
  if (command === 'self-test') return selfTest(input);
  if (command !== 'judge') throw new Error('usage: judge <answers.json> <out.json> [date] | self-test <out.json>');
  const rows = JSON.parse(readFileSync(input, 'utf8')).answers as { id: string; path: string; firstSpoken: string | null; answer: string }[];
  const judged = await judgeRows(rows, today ?? new Date().toISOString().slice(0, 10));
  writeFileSync(out, JSON.stringify(rows.map((row, index) => ({ ...row, judgement: judged[index] })), null, 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main();
