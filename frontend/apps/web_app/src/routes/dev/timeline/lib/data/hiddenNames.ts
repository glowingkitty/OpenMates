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
	const hidden = rows.flatMap((m) => (m.role === 'user' ? (m.pii_mappings ?? []) : []));
	return (text) => restorePIIInText(text, hidden);
}
