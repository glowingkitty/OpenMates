/**
 * Which general suggestions were already asked, so they do not come back after a reload. Own
 * suggestions need no such list: sending one deletes it. What someone asked is private, so the
 * list is encrypted with the account's key; another account on this device cannot read it.
 */
import { decryptWithMasterKey, encryptWithMasterKey } from '@openmates/ui/src/services/cryptoService';

const KEY = 'tl-asked-ideas';

/** Empty when there is no list, or when it belongs to another account. */
export async function readAsked(): Promise<Set<string>> {
	const stored = localStorage.getItem(KEY);
	const plain = stored ? await decryptWithMasterKey(stored) : null;
	if (!plain) return new Set();
	const ids: unknown = JSON.parse(plain);
	return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
}

export async function writeAsked(ids: ReadonlySet<string>): Promise<void> {
	const encrypted = await encryptWithMasterKey(JSON.stringify([...ids]));
	if (!encrypted) throw new Error('the key of the account is not there');
	localStorage.setItem(KEY, encrypted);
}
