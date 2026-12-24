// The same cases as the Rust original (known_people_tests.rs): famous people stay readable,
// private people stay marked, in English and German.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeWebPIIMatches, type WebPIIEntity } from '../webPIIMatches';

const RUST = resolve(__dirname, '../../../../../../../../packages/openmates-rust/src/web_composer');
const people = new Set(readFileSync(resolve(RUST, 'known_people.txt'), 'utf8').split('\n').filter(Boolean));
type Case = { text: string; found: [string, string][]; marked: string[]; besides?: string[]; saved?: string[] };
const cases: Case[] = JSON.parse(readFileSync(resolve(RUST, 'known_people_cases.json'), 'utf8'));

const entities = ({ text, found }: Case): WebPIIEntity[] => found.map(([label, original]) => {
  const start = text.indexOf(original);
  return { label, original, start, end: start + original.length, confidence: 0.99 };
});

describe('well-known people are not private', () => {
  // contract-test: supporting surface=gui.web assertions=pii.composer.known-people-not-private
  it.each(cases)('$text', (item) => {
    // `saved`: the person's own entries from their privacy settings.
    const personalDataEntries = (item.saved ?? []).map(textToHide => ({ id: 'own', textToHide, replaceWith: '[OWN]' }));
    const got = mergeWebPIIMatches(item.text, entities(item), { knownPeopleStayVisible: true, personalDataEntries }, people).map(m => m.match);
    expect(got.sort()).toEqual([...item.marked, ...(item.besides ?? [])].sort());
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.known-people-not-private
  it('marks every name as before when the caller does not ask, or without a list', () => {
    const item = cases[0];
    expect(mergeWebPIIMatches(item.text, entities(item), {}, people).map(m => m.match)).toEqual(['Albert', 'Einstein']);
    expect(mergeWebPIIMatches(item.text, entities(item), { knownPeopleStayVisible: true }).map(m => m.match)).toEqual(['Albert', 'Einstein']);
  });
});
