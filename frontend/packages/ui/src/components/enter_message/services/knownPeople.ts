/**
 * Well-known people are not private: which name findings of the local model may stay readable in
 * "When was Albert Einstein born?". Asked for with the option `knownPeopleStayVisible`.
 *
 * Twin of packages/openmates-rust/src/web_composer/known_people.rs (rules and reasons there); both
 * are held equal by known_people_cases.json. The Rust core carries the list of names; here the
 * caller passes it, and without a list every name stays marked.
 */
const MAX_WORDS = 6;
const RELATION_REACH = 3;
const OWN_WORDS = new Set([
	'my', 'our', 'your', 'mein', 'meine', 'meinem', 'meinen', 'meiner', 'meines', 'unser', 'unsere', 'unserem', 'unseren', 'unserer', 'unseres', 'dein',
	'deine', 'deinem', 'deinen', 'deiner', 'deines', 'euer', 'eure', 'eurem', 'euren', 'eurer', 'eures',
]);
const RELATION_PARTS = [
	'friend', 'neighbor', 'neighbour', 'doctor', 'dentist', 'landlord', 'landlady', 'tenant', 'manager', 'teacher', 'coach', 'colleague', 'coworker',
	'co-worker', 'partner', 'husband', 'wife', 'brother', 'sister', 'mother', 'father', 'daughter', 'uncle', 'cousin', 'nephew', 'niece', 'grandpa',
	'grandma', 'lawyer', 'attorney', 'accountant', 'therapist', 'client', 'customer', 'patient', 'student', 'roommate', 'flatmate', 'classmate',
	'nanny', 'sitter', 'contractor', 'plumber', 'employee', 'employer', 'supervisor', 'professor', 'tutor', 'trainer', 'family', 'contact', 'freund',
	'nachbar', 'arzt', 'ärzt', 'vermieter', 'mieter', 'chef', 'lehrer', 'anwalt', 'anwält', 'kolleg', 'vater', 'mutter', 'bruder', 'brüder',
	'schwester', 'onkel', 'tante', 'tochter', 'töchter', 'kund', 'klient', 'therapeut', 'schüler', 'doktor', 'berater', 'hausmeister', 'handwerker',
	'familie', 'neffe', 'nichte', 'schwager', 'schwägerin', 'betreuer', 'mitarbeiter', 'verlobte',
];
const RELATION_WORDS = new Set([
	'boss', 'bosses', 'son', 'sons', 'mom', 'mum', 'dad', 'aunt', 'aunts', 'ex', 'mate', 'mates', 'buddy', 'gp', 'vet', 'name', 'namen', 'mann', 'frau',
	'sohn', 'söhne', 'opa', 'oma', 'mama', 'papa', 'kind', 'kinder', 'child', 'children', 'kid', 'kids',
]);
const GREETINGS = new Set([
	'dear', 'hi', 'hello', 'hey', 'hallo', 'liebe', 'lieber', 'regards', 'sincerely', 'cheers', 'gruß', 'grüße', 'grüßen', 'gruss', 'grüsse', 'grüssen',
]);
const INTRODUCTIONS = new Set(['i am', 'this is', 'ich bin', 'ich heiße', 'ich heisse', 'hier ist', 'hier spricht']);
const FORMS_OF_ADDRESS = new Set([
	'mr', 'mrs', 'ms', 'miss', 'mister', 'herr', 'herrn', 'frau',
]);
const TITLES = new Set([
	'dr', 'prof', 'doctor', 'professor', 'doktor', 'familie', 'family',
]);

export interface NameRange { start: number; end: number }
interface Word extends NameRange { key: string; capital: boolean; gap: string }

const WORD = /[\p{Alphabetic}0-9]+(?:['’-][\p{Alphabetic}0-9]+)*/gu;

function wordsOf(text: string): Word[] {
	let last = 0;
	return Array.from(text.matchAll(WORD), (m) => {
		const start = m.index!;
		const word = {
			key: m[0].replace(/’/g, "'").toLowerCase(), capital: /^\p{Uppercase}/u.test(m[0]),
			start, end: start + m[0].length, gap: text.slice(last, start),
		};
		last = word.end;
		return word;
	});
}

/** Article references ("@wikipedia:en:Ada_Lovelace") with blanks for underscores: the name in them counts like any other; offsets stay the same. */
const withArticleNames = (text: string) => text.replace(/@wikipedia:[a-z]{2,10}:\S+/gi, (found) => found.replace(/_/g, ' '));

const joins = (gap: string) => /^(?:\.?[ \u00a0]|\.)$/.test(gap);

function listedAt(words: Word[], from: number, people: ReadonlySet<string>): number {
	let reach = 1;
	while (reach < MAX_WORDS && from + reach < words.length && joins(words[from + reach].gap)) reach++;
	for (let n = reach; n > 0; n--) {
		const key = words.slice(from, from + n).map((w) => w.key).join(' ');
		if (people.has(key) || ["'s", 's'].some((end) => key.endsWith(end) && people.has(key.slice(0, -end.length)))) return n;
	}
	return 0;
}

const isRelation = (key: string) => RELATION_WORDS.has(key) || RELATION_PARTS.some((part) => key.includes(part));

function speaksOfOwnPeople(words: Word[]): boolean {
	return words.some((w, i) => OWN_WORDS.has(w.key) && words.slice(i + 1, i + 1 + RELATION_REACH).some((next) => isRelation(next.key)));
}

function ledInAsPrivate(words: Word[], from: number, count: number): boolean {
	if (from === 0) return false;
	const before = words[from - 1];
	if (GREETINGS.has(before.key) || FORMS_OF_ADDRESS.has(before.key) || before.key === "i'm") return true;
	if (from >= 2 && INTRODUCTIONS.has(`${words[from - 2].key} ${before.key}`)) return true;
	if (count > 1) return false;
	const startsSentence = from === 1 || /[.!?:\n]/.test(before.gap);
	return TITLES.has(before.key) || (before.capital && joins(words[from].gap) && !startsSentence);
}

/** Ranges of listed names that may stay readable; empty as soon as one of them stands for a private person. */
export function readableNameRanges(text: string, names: NameRange[], people: ReadonlySet<string>): NameRange[] {
	const words = wordsOf(withArticleNames(text));
	if (names.length === 0 || speaksOfOwnPeople(words)) return [];
	const out: NameRange[] = [];
	for (let i = 0; i < words.length; ) {
		const count = listedAt(words, i, people);
		if (count === 0) { i++; continue; }
		const start = words[i].start;
		const end = words[i + count - 1].end;
		if (ledInAsPrivate(words, i, count)) return [];
		if (names.some((n) => !(n.start >= start && n.end <= end) && n.start <= end + 1 && n.end + 1 >= start)) return [];
		out.push({ start, end });
		i += count;
	}
	return out;
}
