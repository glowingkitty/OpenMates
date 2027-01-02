/**
 * Words of an answer: sentences, the polite openings and closings that say nothing about the
 * chat, and shortening at word boundaries. Everything returned is text that is really there.
 */

const OPENING =
	/^(?:sure(?: thing)?|of course|certainly|absolutely|definitely|got it|okay|ok|great|perfect|no problem|(?:great|good|excellent|interesting) (?:question|idea|choice)|(?:i(?:'|’)d be |i am |i(?:'|’)m )?(?:happy|glad) to help(?: you)?(?: with (?:that|this))?|thanks?(?: you)?(?: for [^.!,]{0,40})?|hi(?: there)?|hello(?: there)?|hey(?: there)?|gerne?|na klar|klar|natürlich|selbstverständlich|sicher|alles klar|(?:gute|tolle|spannende|interessante) (?:frage|idee)|hallo|hi|guten (?:morgen|tag|abend)|danke(?: dir| für [^.!,]{0,40})?|claro(?: que sí)?|por supuesto|hola|bien sûr|bonjour|avec plaisir)(?=[\s,.!:–—-]|$)[\s,.!:–—-]*/i;
const HERE =
	/^(?:here(?:'|’)?s|here (?:is|are|you go|you are)|below (?:is|are)|this is|hier (?:ist|sind|kommt|kommen|findest du|hast du)|anbei|aquí (?:tienes|está)|voici|voilà)(?=[\s,.!:]|$)[\s,:]*/i;
const EMPTY_REST =
	/^(?:it|this|that|what(?: i| you|’s|'s)? .*|(?:the|your|a|an|my) (?:answer|result|response|overview|summary|list|table|version|code|translation|text)|die (?:antwort|übersicht|liste|tabelle|übersetzung)|das ergebnis|der (?:text|code)|deine (?:liste|übersicht)|(?:eine?|a|an) (?:kurze |quick |short |brief )?(?:übersicht|overview|summary|zusammenfassung|liste|list))$/i;
const CLOSING =
	/^(?:let me know|feel free|would you like|do you want|if you(?:(?:'|’)d)? (?:want|like|need|tell|share)|want me to|shall i|should i|i can also|i hope|hope (?:this|that)|enjoy|good luck|have (?:fun|a )|sag (?:mir )?(?:einfach )?bescheid|möchtest du|soll ich|wenn du (?:willst|magst|möchtest|mir)|falls du|ich kann dir auch|ich hoffe|viel (?:spaß|erfolg|glück)|guten appetit|melde dich)\b/i;
/** What the answer of a call begins with: the question said again ("You want to know why the sky is blue."). */
const RESTATED =
	/^(?:you (?:want|asked|wonder)|you(?:'|’)d like|you would like|you(?:'|’)re (?:asking|wondering|looking)|you are (?:asking|wondering|looking)|du (?:möchtest|willst|fragst|suchst|hättest gern)|sie (?:möchten|wollen|fragen|suchen))(?=\s)/i;
/** It is one short sentence; a longer one says something of its own. */
const RESTATED_WORDS = 14;
/** "You want to know ..." is the question also when it is long, as long as nothing follows a comma. */
const ASKED =
	/^(?:you(?: want to know|(?:'|’)d like to know| would like to know| asked| wonder|(?:'|’)re (?:asking|wondering)| are (?:asking|wondering))|du (?:möchtest wissen|willst wissen|fragst)|sie (?:möchten wissen|wollen wissen|fragen))(?=\s)[^,;:–—]*$/i;
/** Sentences that only lead to the answer or answer a thank-you. */
const LEADS_ON =
	/^(?:here(?:'|’)?s|here (?:is|are|you go|you are)|below (?:is|are)|hier (?:ist|sind|kommt|kommen|findest du|hast du)|anbei|aquí (?:tienes|está)|voici|voilà)(?![\p{L}\p{N}])/iu;
const SAYS_NOTHING =
	/^(?:you(?:(?:'|’)re| are) (?:very |most )?welcome|my pleasure|no worries|gern geschehen|bitte ?(?:schön|sehr)|de nada|je vous en prie|(?:that(?:'|’)?s|that is|das ist) (?:an? |eine? )?(?:\p{L}+ )?(?:great|good|excellent|interesting|gute|tolle|spannende|interessante) (?:question|frage)|let me (?:check|look|see|explain|think|find)|i(?:(?:'|’)ll| will) (?:check|look|find)|(?:just )?(?:one|a) (?:moment|second)|(?:einen )?moment|lass mich|ich (?:schaue|sehe) (?:kurz |mal )?nach)(?![\p{L}\p{N}])/iu;
/** Points after which a sentence does not end. */
const ABBREVIATION =
	/(?:\b(?:e\.g|i\.e|etc|approx|vs|no|nr|dr|mr|mrs|ms|prof|st|ca|bzw|usw|ggf|inkl|zzgl|abs|art|str|tel|min|max|z\.\s?b|d\.\s?h|u\.\s?a|z|d|u|o)|\b\p{L}|\d)\.$/iu;

const capital = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** Splits plain text into sentences; dates ("12. März") and abbreviations stay whole. */
export function sentences(text: string): string[] {
	const parts = text.split(/(?<=[.!?…]["”“»)]?)\s+(?=[\p{Lu}\p{N}"“„«(¿¡])|(?<=[。！？])/u);
	const out: string[] = [];
	for (const part of parts) {
		const previous = out[out.length - 1];
		if (previous && ABBREVIATION.test(previous)) out[out.length - 1] = `${previous} ${part}`;
		else out.push(part);
	}
	return out.map((part) => part.trim()).filter(Boolean);
}

/** Without "Sure!", "Great question!" and the like. */
function withoutGreeting(sentence: string): string {
	let rest = sentence.trim();
	for (let before = ''; before !== rest; ) {
		before = rest;
		rest = rest.replace(OPENING, '');
	}
	return rest;
}

/** A sentence without its polite opening; empty when nothing else is left. */
export function withoutOpening(sentence: string): string {
	let rest = withoutGreeting(sentence);
	const here = rest.replace(HERE, '');
	if (here !== rest) {
		rest = here.replace(/[:.!]+$/, '').trim();
		if (EMPTY_REST.test(rest)) return '';
	}
	rest = rest.replace(/:$/, '').trim();
	return /[\p{L}\p{N}]/u.test(rest) ? capital(rest) : '';
}

/**
 * An answer without the opening that only says the question again, since the big words of a card are
 * the answer itself. Empty when there is nothing else: such a card shows its title alone. A question
 * as the only sentence is asked by the answer, and a number is always part of an answer.
 */
export function withoutRestated(markdown: string): string {
	const text = markdown.trimStart();
	const [first] = sentences(text.split('\n', 1)[0]);
	if (!first) return markdown;
	const rest = text.slice(first.length).trimStart();
	const more = /[\p{L}\p{N}]/u.test(rest);
	if (more && /^[^#>|*-].*[?？]$/.test(first)) return rest;
	if (!restates(withoutOpening(first))) return markdown;
	if (more) return rest;
	return /\d/.test(first) ? markdown : '';
}

/** The sentence only says what was asked. */
function restates(sentence: string): boolean {
	const said = sentence.replace(/^(?:so|also|alright|all right)[\s,]+/i, '');
	return ASKED.test(said) || (RESTATED.test(said) && wordCount(said) <= RESTATED_WORDS);
}

/**
 * The whole sentences that tell something, for a card without a drawing: no greeting, no lead to a
 * list, no closing, and not the question said again. A question counts only when nothing else is said.
 */
export function statements(text: string): string[] {
	const said = sentences(text).flatMap((sentence) => {
		const rest = withoutGreeting(sentence);
		if (CLOSING.test(rest) || SAYS_NOTHING.test(rest)) return [];
		const told = LEADS_ON.test(rest) ? (/:\s+(.+)$/.exec(rest)?.[1] ?? '') : rest;
		return /[\p{L}\p{N}]/u.test(told) && !told.endsWith(':') ? [capital(told)] : [];
	});
	while (said.length && restates(said[0]) && (said.length > 1 || !/\d/.test(said[0]))) said.shift();
	const told = said.filter((sentence) => !/[?？]$/.test(sentence));
	return together(told.length ? told : said);
}

/** The sentences that carry content, in their order. */
export function contentSentences(text: string, keepLeads = false): string[] {
	const all = sentences(text).filter((sentence) => !CLOSING.test(sentence));
	// "Here is a draft:" only leads to what follows
	const telling = all.filter((sentence) => !sentence.endsWith(':'));
	return (keepLeads || !telling.length ? all : telling)
		.map(withoutOpening)
		.filter(Boolean);
}

/** Without a quotation mark whose partner is missing: what it quotes goes on before or after these words. */
export function withoutLoneQuote(text: string): string {
	const marks = text.match(/["“”„«»]/g) ?? [];
	return marks.length === 1 ? text.replace(/^["“„«]\s*|(?<!\d)[.,]*["”“»]$/, '') : text;
}

/** Words of a first sentence that only makes sense next to the question. */
const HOLLOW = new Set(
	(
		'yes yep yeah no nope mostly usually often sometimes maybe perhaps probably possibly partly rarely generally not really quite always never it depends both neither ' +
		'ja nein jein doch meistens meist oft manchmal vielleicht wahrscheinlich möglicherweise teilweise selten eher schon leider nicht wirklich ganz immer nie es das kommt drauf darauf an beides ' +
		'sí no depende quizás normalmente siempre nunca oui non parfois peut être ça dépend'
	).split(' ')
);

/** "Yes, mostly": it says nothing without the question. */
export const isHollow = (text: string): boolean => {
	const words = text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	return words.length > 0 && words.length <= 4 && words.every((word) => HOLLOW.has(word));
};

/** A sentence that says nothing alone takes the next one along. */
export function together(said: string[]): string[] {
	const [first, next, ...rest] = said;
	return next && isHollow(first) ? [`${first} ${next}`, ...rest] : said;
}

export const wordCount = (text: string): number => (text.match(/[\p{L}\p{N}]+/gu) ?? []).length;

/** Ends of a cut that would look broken: a loose article, preposition or conjunction. */
const LOOSE =
	/\s(?:a|an|the|of|to|in|on|at|for|and|or|with|by|from|is|are|der|die|das|den|dem|ein|eine|einen|einem|und|oder|mit|von|zu|zum|zur|im|in|am|an|auf|für|ist|sind)$/i;

/** At most `limit` characters, cut between words and marked with "…". */
export function shorten(text: string, limit: number): string {
	const clean = text.trim().replace(/[.:;,]+$/, '');
	if (clean.length <= limit) return clean;
	const window = clean.slice(0, limit);
	const space = window.lastIndexOf(' ');
	// one word longer than the limit stays whole: half a word is no word
	let cut = space > 0 ? window.slice(0, space) : (/^\S+/.exec(clean)?.[0] ?? clean);
	while (LOOSE.test(cut)) cut = cut.replace(LOOSE, '');
	return `${cut.replace(/[\s,;:.(–—-]+$/, '')}…`;
}

/** Where a thought can end: before a comma, a dash, a bracket, a colon or the next sentence. */
const CLAUSE = /[,;:](?=\s)|\s[–—-](?=\s)|\s(?=\()|[.!?](?=\s)/g;
/** What follows these words changes what was said before them. */
const CONDITION =
	/^[\s,;:.!?(–—-]*(?:unless|except|but|if|when|only|provided|as long as|until|without|though|although|however|außer|aber|wenn|falls|sofern|solange|nur|bis|ohne|sondern|jedoch|allerdings|obwohl)(?![\p{L}\p{N}])/iu;
const OPEN_CONDITION =
	/^(?:if|when|unless|although|though|while|because|since|once|before|after|wenn|falls|sofern|obwohl|während|weil|da|sobald|bevor|nachdem)(?![\p{L}\p{N}])/iu;
/** "flour, eggs and milk": the parts of an enumeration belong together. */
const ENUMERATION = /^[\s,]*(?:[\p{L}\p{N}-]+\s+){0,2}[\p{L}\p{N}-]+(?:,|\s+(?:and|or|und|oder|sowie)\s)/iu;

/**
 * A thought in full: up to `limit` characters, ending where one of its clauses ends. It is only
 * cut in the middle (and then marked with "…") when no clause fits or the rest is a condition.
 */
export function thought(text: string, limit: number): string {
	const clean = text.trim().replace(/[.:;,]+$/, '');
	if (clean.length <= limit) return clean;
	if (!OPEN_CONDITION.test(clean)) {
		const ends = [...clean.matchAll(CLAUSE)].map((match) => match.index).filter((at) => at <= limit);
		for (const at of ends.reverse()) {
			const [head, rest] = [clean.slice(0, at).trim(), clean.slice(at)];
			if (wordCount(head) >= 3 && !CONDITION.test(rest) && !(rest.startsWith(',') && ENUMERATION.test(rest))) return head;
		}
	}
	return shorten(clean, limit);
}

/** The words that stand alone on a card: a thought, after a "Yes, mostly" when it opens with one. */
export function keyThought(text: string, limit: number): string {
	const [first, ...rest] = sentences(text.trim());
	if (!rest.length || !isHollow(first)) return thought(text, limit);
	return `${first} ${thought(rest.join(' '), limit - first.length - 1)}`;
}

/** The words end where the writer did not end. */
export const isCut = (text: string): boolean => text.endsWith('…');
