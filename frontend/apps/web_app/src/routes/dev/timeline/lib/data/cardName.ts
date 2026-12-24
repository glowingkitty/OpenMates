/**
 * The words in a card's title line. What the person hid from the AI stands in messages and names as
 * a stand-in ("[PERSON_NAME_1_…]"). On the person's own screen the title shows the hidden words
 * again, or leaves them out when this device does not hold them; a stand-in is never shown.
 * Only for what is drawn: nothing from here is stored or sent.
 */
import type { Message } from '@repo/ui';
import { restorePIIInText } from '@openmates/ui/src/components/enter_message/services/piiDetectionService';

type Said = Pick<Message, 'role' | 'pii_mappings'>;

/** "[EMAIL_1_x4f2]", and the short form without the last part. */
const STAND_IN = /\[[A-Z][A-Z0-9_]*_[0-9]+(?:_[A-Za-z0-9_-]+)?\]/g;

export const hasStandIn = (text: string): boolean => text.search(STAND_IN) >= 0;

/** `text` with the hidden words of the person's messages put back. Use it before a text is shortened. */
export function withHiddenWords(text: string, messages: readonly Said[]): string {
	if (!hasStandIn(text)) return text;
	const hidden = messages.flatMap((m) => (m.role === 'user' ? (m.pii_mappings ?? []) : []));
	return restorePIIInText(text, hidden)
		.replace(STAND_IN, '')
		.replace(/\s+([,.;:!?])/g, '$1')
		.replace(/\s{2,}/g, ' ')
		.trim();
}
