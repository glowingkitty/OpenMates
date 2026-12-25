/** Whether the text of a stored message can be shown in the opened chat. */

/** What the app's database puts in place of a message whose key is still on the way. It is no message. */
const KEY_ON_ITS_WAY = '[Decrypting...]';

/** The app's own mark at the start of a visitor's chat; it has no words, so it would be an empty bubble. */
const VISITOR_MARK = JSON.stringify({ type: 'anonymous_feature_notice' });

export function isReadable(content: unknown): content is string {
	return typeof content === 'string' && content.trim() !== '' && content !== KEY_ON_ITS_WAY && content !== VISITOR_MARK;
}
