/**
 * Copies a link that is still being made. Safari only lets a page write to the clipboard while a
 * tap is being handled, so the clipboard is given the promise at once.
 */
import { copyToClipboard } from '@openmates/ui/src/utils/clipboardUtils';

/** False when the browser refused; rejects when there is no link. */
export async function copyLink(link: Promise<string>): Promise<boolean> {
	if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
		try {
			await navigator.clipboard.write([new ClipboardItem({ 'text/plain': link.then((text) => new Blob([text], { type: 'text/plain' })) })]);
			return true;
		} catch (error) {
			// Without a link this rejects just below; a browser that takes no promise gets the finished text.
			console.warn('[timeline/share] the clipboard did not take the coming link', error instanceof Error ? error.name : '');
		}
	}
	return (await copyToClipboard(await link)).success;
}
