/**
 * The names and other private details that were hidden from the AI, put back for the person's own
 * screen. Messages carry stand-ins ("[PERSON_NAME_1_…]"); what they stand for is kept, encrypted,
 * with the person's message on this device. Only for what is drawn or kept encrypted on this
 * device: whatever goes to a server or a model must keep the stand-ins.
 */
import type { Message } from '@repo/ui';
import { restorePIIInText } from '@openmates/ui/src/components/enter_message/services/piiDetectionService';

type Said = Pick<Message, 'role' | 'pii_mappings'>;

/**
 * Puts back what the person's messages in `rows` hid. An answer repeats the stand-ins of earlier
 * messages, so all of them count. Use it before a text is shortened: a cut stand-in is not found.
 */
export function namesFrom(rows: Said[]): (text: string) => string {
	const hidden = hiddenBy(rows);
	return (text) => restorePIIInText(text, hidden);
}

/** What the person's messages in `rows` hid, with what stands for it. */
export function hiddenBy(rows: Said[]): NonNullable<Message['pii_mappings']> {
	return rows.flatMap((m) => (m.role === 'user' ? (m.pii_mappings ?? []) : []));
}

const ARTICLE = /@wikipedia:[a-z]{2,10}:\S+/gi;

/**
 * A question names an article as "@wikipedia:en:Ada_Lovelace". It is drawn as a link, in which the
 * message view does not put names back, so that is done here; the other words stay as they are.
 */
export function namesInArticles(text: string, names: (text: string) => string): string {
	return text.replace(ARTICLE, (reference) => names(reference).replace(/\s+/g, '_'));
}

/** The same content of a result with every text in it put through `names`; the content itself stays as it is. */
export function withNames(content: Record<string, unknown>, names: (text: string) => string): Record<string, unknown> {
	const named = (value: unknown): unknown => {
		if (typeof value === 'string') return names(value);
		if (Array.isArray(value)) return value.map(named);
		if (value && typeof value === 'object') return withNames(value as Record<string, unknown>, names);
		return value;
	};
	return Object.fromEntries(Object.entries(content).map(([key, value]) => [key, named(value)]));
}
