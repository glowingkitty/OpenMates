/**
 * The private details the check found in the words of the text field, as a person sees them: the
 * parts of one name or address are one detail, and a word that is shared this time is shared
 * wherever it stands in the message. Pure; what counts as private is decided by the check alone.
 */
import {
	detectPII,
	isMandatoryPIICategory,
	PII_TYPE_TO_CATEGORY,
	type PIIDetectionOptions,
	type PIIMatch,
	type PIIType
} from '@openmates/ui/src/components/enter_message/services/piiDetectionService';
import { modelPIIMatchId } from '@openmates/ui/src/components/enter_message/services/webPIIMatches';

/** A word that goes out as written, in this message only. */
export interface SharedWord {
	type: PIIType;
	text: string;
}

export type DetailKind = 'name' | 'address' | 'number' | 'other';

export interface PrivateDetail {
	start: number;
	end: number;
	text: string;
	kind: DetailKind;
	parts: PIIMatch[];
	/** The list of words that are never hidden applies to it; it does not to keys and to the person's own entries. */
	canNeverHide: boolean;
}

const KINDS: Partial<Record<PIIType, DetailKind>> = {
	PERSON_NAME: 'name',
	ADDRESS: 'address',
	CITY: 'address',
	EMAIL: 'address',
	IPV4: 'address',
	IPV6: 'address',
	MAC_ADDRESS: 'address',
	PHONE: 'number',
	BANK_ACCOUNT: 'number',
	CREDIT_CARD: 'number',
	IBAN: 'number',
	SSN: 'number',
	TAX_ID: 'number',
	PASSPORT: 'number',
	GOVERNMENT_ID: 'number',
	DRIVERS_LICENSE: 'number',
	IMEI: 'number',
	VEHICLE_PLATE: 'number'
};

const plain = (words: string): string => words.trim().toLowerCase();
const letter = /[\p{L}\p{N}]/u;

/** What may stand between two parts of the same name or address. */
const BETWEEN: Partial<Record<PIIType, RegExp>> = { PERSON_NAME: /^ $/, ADDRESS: /^[ ,\n]{1,3}$/ };

export function detailsOf(text: string, found: readonly PIIMatch[]): PrivateDetail[] {
	const details: PrivateDetail[] = [];
	for (const part of [...found].sort((a, b) => a.startIndex - b.startIndex)) {
		const canNeverHide = !part.id.startsWith('pii-PERSONAL_DATA-') && !isMandatoryPIICategory(PII_TYPE_TO_CATEGORY[part.type]);
		const last = details.at(-1);
		const goesOn = last && last.parts[0].type === part.type && last.canNeverHide === canNeverHide
			&& BETWEEN[part.type]?.test(text.slice(last.end, part.startIndex));
		if (last && goesOn) {
			last.parts.push(part);
			last.end = part.endIndex;
			last.text = text.slice(last.start, last.end);
			continue;
		}
		details.push({
			start: part.startIndex,
			end: part.endIndex,
			text: text.slice(part.startIndex, part.endIndex),
			kind: KINDS[part.type] ?? 'other',
			parts: [part],
			canNeverHide
		});
	}
	return details;
}

/** The same detail written twice is one. */
export const countOf = (details: readonly PrivateDetail[]): number => new Set(details.map((d) => plain(d.text))).size;

/** The words to put on the list of those that are never hidden: a name as a whole, an address part by part, as the check compares them. */
export const neverHideWords = (detail: PrivateDetail): string[] =>
	detail.kind === 'name' ? [detail.text] : detail.parts.map((part) => part.match);

/** The words changed: a find that was not touched moves along until the next check; one that was, goes. */
export function movedFinds(found: readonly PIIMatch[], before: string, after: string): PIIMatch[] {
	if (before === after) return [...found];
	const shorter = Math.min(before.length, after.length);
	let head = 0;
	while (head < shorter && before[head] === after[head]) head++;
	let tail = 0;
	while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
	const by = after.length - before.length;
	return found.flatMap((find) => {
		const moved = find.endIndex <= head ? 0 : find.startIndex >= before.length - tail ? by : undefined;
		if (moved === undefined) return [];
		const [start, end] = [find.startIndex + moved, find.endIndex + moved];
		// "Ann" that became "Anna" is another word.
		const grew = (letter.test(after[start - 1] ?? '') && !letter.test(before[find.startIndex - 1] ?? '')) ||
			(letter.test(after[end] ?? '') && !letter.test(before[find.endIndex] ?? ''));
		return grew ? [] : [{ ...find, startIndex: start, endIndex: end }];
	});
}

const isShared = (text: string, shared: readonly SharedWord[]): boolean => shared.some((word) => plain(word.text) === plain(text));

/** The ids under which the check leaves the shared words alone, as far as they are known before it runs. */
export function idsBefore(text: string, options: PIIDetectionOptions, shared: readonly SharedWord[]): Set<string> {
	if (shared.length === 0) return new Set();
	const byPattern = detectPII(text, options).filter((find) => isShared(find.match, shared));
	return new Set([...shared.map((word) => modelPIIMatchId(word.type, word.text)), ...byPattern.map((find) => find.id)]);
}

/** More rounds than this mean that the check does not settle; what it still finds is hidden. */
const MAX_ROUNDS = 5;

/**
 * Runs the check until none of the shared words is found under a new id (the place in the text is
 * part of some ids). Gives the ids and what is left to be hidden.
 */
export async function withoutShared<T extends { id: string }>(
	check: (ids: ReadonlySet<string>) => Promise<T[]>,
	wordsOf: (find: T) => string,
	shared: readonly SharedWord[],
	known: ReadonlySet<string>
): Promise<{ ids: Set<string>; found: T[] }> {
	const ids = new Set(known);
	for (let round = 1; ; round++) {
		const found = await check(ids);
		const again = found.filter((find) => !ids.has(find.id) && isShared(wordsOf(find), shared));
		if (again.length === 0 || round === MAX_ROUNDS) return { ids, found };
		for (const find of again) ids.add(find.id);
	}
}

/** The chosen model in front of the words (existing mention routing); it is not part of them. */
const MODEL = /^@(?:ai-model|best-model):\S+\s+/;

/** Whether these texts are the given words or pieces of them, so that the choices made for the words count. */
export const arePiecesOf = (words: string, texts: readonly string[]): boolean =>
	texts.length > 0 && texts.every((text) => words.includes(text.replace(MODEL, '').trim()));
