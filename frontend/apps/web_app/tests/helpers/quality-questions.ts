/** The quality question set (scripts/fixtures/quality-questions) and how one answer is read back for judging. */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

const ROOT = path.resolve(__dirname, '../../../../..');
const SET_DIR = path.join(ROOT, 'scripts/fixtures/quality-questions');

export type QualityQuestion = { id: string; language: string; kind: string; text: string; clip: string };

export type SavedAnswer = { id: string; path: 'engine' | 'handed over' | 'ordinary' | 'typed'; heard: string; firstSpoken: string | null; answer: string; model: string | null };

/** Mark budget of one call and of a whole run; the receipt admits 192 in all (scripts/ci_environment.py). */
export const MARKS_PER_CALL = 11;
export const MARKS_PER_RUN = 192;

/** All questions that can be tested today. */
export function loadQualityQuestions(): QualityQuestion[] {
  const all = JSON.parse(readFileSync(path.join(SET_DIR, 'questions.json'), 'utf8')).questions as
    { id: string; language: string; kind: string; turns: string[]; testable: string }[];
  return all.filter(question => question.testable === 'yes').map(question => ({ id: question.id, language: question.language, kind: question.kind,
    text: question.turns[0], clip: path.join(SET_DIR, `${question.id}.flac`) }));
}

/** Wraps the progress recorder so one call keeps at most eleven values and the run at most 192. */
export function limitedMarks(record: (name: string, value: number | null) => void) {
  const perCall = new Map<string, number>();
  let total = 0;
  return (name: string, value: number | null) => {
    const call = name.split('_').slice(0, 2).join('_');
    const used = perCall.get(call) ?? 0;
    // The last place of a call is kept for its result (stored encrypted once, charged once) or for where it stopped.
    if (used >= MARKS_PER_CALL - (/_(ok|stopped_at)$/.test(name) ? 0 : 1) || total >= MARKS_PER_RUN) return;
    perCall.set(call, used + 1);
    total += 1;
    record(name, value);
  };
}

/** What the person hears first: the answer's first sentence, which both voice paths speak before anything else. */
export function firstSentence(answer: string): string {
  const line = answer.split('\n')[0];
  return line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
}

/** Save the answers in the one form the test run may hand out (scripts/ci_environment.py checks every field). */
export function saveAnswers(file: string, answers: SavedAnswer[]): void {
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, answers: answers.map(row => ({ ...row, answer: row.answer.slice(0, 6_000) })) }));
}

/** Text of the newest answer once it stopped growing, and the model line shown with it. */
export async function readFinishedAnswer(page: Page, timeout = 90_000): Promise<{ answer: string; model: string | null }> {
  const answer = page.getByTestId('tl-conversation-answer').last();
  const typed = page.getByTestId('message-assistant').last();
  let previous = '';
  let unchanged = 0;
  await expect.poll(async () => {
    const node = (await answer.count()) ? answer : typed;
    const text = ((await node.innerText({ timeout: 2_000 }).catch(() => '')) ?? '').trim();
    unchanged = text && text === previous ? unchanged + 1 : 0;
    previous = text;
    return unchanged;
  }, { timeout, intervals: [1_000] }).toBeGreaterThanOrEqual(3);
  const node = (await answer.count()) ? answer : typed;
  const model = await node.getByTestId('generated-by').first().textContent({ timeout: 1_500 }).catch(() => null);
  return { answer: previous, model: model?.trim() ?? null };
}
