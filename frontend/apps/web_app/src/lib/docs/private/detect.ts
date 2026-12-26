/**
 * The app's own private-detail check, run in the page. Patterns answer at once; the name model (a large
 * download that also asks a licence server for an install id, never for text) is used only when the caller
 * asks for it with `names: true`. The typed text is handled in memory only: the code on this path (the
 * pattern detection, the merge, the replace and restore functions) makes no request and writes nothing.
 */
import {
	createPIIMappingsForStorage,
	PII_TYPE_TO_CATEGORY,
	replacePIIWithPlaceholders,
	restorePIIInText,
	type PIIDetectionOptions,
	type PIIMappingForStorage,
	type PIIMatch,
	type PIIType
} from '@openmates/ui/src/components/enter_message/services/piiDetectionService';
import { mergeWebPIIMatches } from '@openmates/ui/src/components/enter_message/services/webPIIMatches';

/** A piece of a text: plain, or a find (`placeholder` is what leaves the device instead of `text`). */
export interface Part {
	text: string;
	placeholder?: string;
}

export interface Found {
	matches: PIIMatch[];
	/** The text as the composer sends it: finds replaced by their placeholders. */
	sent: string;
	/** The pairs the app keeps (encrypted) to show the original again. */
	mappings: PIIMappingForStorage[];
	/** The typed text cut into plain pieces and finds. */
	parts: Part[];
}

export interface FindOptions {
	/** Also ask the name model. Downloads about 82 MB; only after the person started typing. */
	names?: boolean;
}

/** Default settings of a visitor without an account: everything on, well-known people stay readable. */
const DEFAULTS: PIIDetectionOptions = { knownPeopleStayVisible: true };

/** Types that only the model finds; the other types have a pattern. */
const MODEL_ONLY: ReadonlySet<PIIType> = new Set<PIIType>([
	'PERSON_NAME', 'ADDRESS', 'CITY', 'ORGANISATION', 'BANK_ACCOUNT', 'GOVERNMENT_ID', 'DRIVERS_LICENSE', 'IMEI'
]);

/** The kinds of the tiles, with the categories of the app's own table (PII_TYPE_TO_CATEGORY) they stand for. */
const KIND_GROUPS = [
	{ id: 'names', icon: 'user', categories: ['names'] },
	{ id: 'emails', icon: 'mail', categories: ['email_addresses'] },
	{ id: 'phones', icon: 'phone', categories: ['phone_numbers'] },
	{ id: 'addresses', icon: 'home', categories: ['addresses'] },
	{ id: 'cards', icon: 'billing', categories: ['credit_card_numbers'] },
	{ id: 'keys', icon: 'secret', categories: ['api_keys', 'private_keys', 'jwt_tokens', 'generic_secrets'] },
	{ id: 'ids', icon: 'legal', categories: ['government_ids', 'passport_numbers', 'social_security_numbers', 'tax_id_vat'] },
	{ id: 'banks', icon: 'money', categories: ['iban_bank_account'] }
] as const;

export type KindId = (typeof KIND_GROUPS)[number]['id'];
export interface Kind {
	id: KindId;
	icon: string;
}

/** Kinds the check really covers: some type of the category table has the category and a way to find it. */
export function coveredKinds(withNames: boolean): Kind[] {
	const types = Object.keys(PII_TYPE_TO_CATEGORY) as PIIType[];
	return KIND_GROUPS.filter((group) =>
		types.some((type) => (group.categories as readonly string[]).includes(PII_TYPE_TO_CATEGORY[type]) && (withNames || !MODEL_ONLY.has(type)))
	).map(({ id, icon }) => ({ id, icon }));
}

/** The text cut at the finds. */
export function partsOf(text: string, matches: PIIMatch[]): Part[] {
	const parts: Part[] = [];
	let at = 0;
	for (const match of [...matches].sort((a, b) => a.startIndex - b.startIndex)) {
		if (match.startIndex < at) continue;
		if (match.startIndex > at) parts.push({ text: text.slice(at, match.startIndex) });
		parts.push({ text: match.match, placeholder: match.placeholder });
		at = match.endIndex;
	}
	if (at < text.length) parts.push({ text: text.slice(at) });
	return parts;
}

/** A text that holds placeholders, cut at them; `text` of a find is the original the mappings give back. */
export function partsOfPlaceholders(text: string, mappings: PIIMappingForStorage[]): Part[] {
	let parts: Part[] = [{ text }];
	for (const { placeholder, original } of mappings) {
		parts = parts.flatMap((part) => {
			if (part.placeholder) return [part];
			const pieces = part.text.split(placeholder);
			return pieces.flatMap((piece, i) => [
				...(piece ? [{ text: piece }] : []),
				...(i < pieces.length - 1 ? [{ text: original, placeholder }] : [])
			]);
		});
	}
	return parts;
}

/** The same steps as the composer's send: find, replace, keep the pairs. */
export async function findPrivate(text: string, { names = false }: FindOptions = {}): Promise<Found> {
	let matches = text ? mergeWebPIIMatches(text, [], DEFAULTS) : [];
	if (names && text) {
		const { detectPIIForWeb, isWebPIIModelEnabled, preloadWebPIIDetector } = await import(
			'@openmates/ui/src/components/enter_message/services/webPIIDetectionService'
		);
		if (isWebPIIModelEnabled()) {
			await preloadWebPIIDetector();
			matches = await detectPIIForWeb(text, DEFAULTS, { purpose: 'preview' });
		}
	}
	return {
		matches,
		sent: replacePIIWithPlaceholders(text, matches),
		mappings: createPIIMappingsForStorage(matches),
		parts: partsOf(text, matches)
	};
}

export { restorePIIInText };
