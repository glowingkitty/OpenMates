/** Whether the text of a stored message can be shown in the opened chat. */

/** What the app's database puts in place of a message whose key is still on the way. It is no message. */
const KEY_ON_ITS_WAY = '[Decrypting...]';

export function isReadable(content: unknown): content is string {
	return typeof content === 'string' && content.trim() !== '' && content !== KEY_ON_ITS_WAY;
}
