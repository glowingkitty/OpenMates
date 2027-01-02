/**
 * readable: a stored result somebody pressed, as soon as it can be read. Right after the page has
 * loaded its key can still be on the way; until then it is not a result without a larger view.
 */
import type { EmbedData } from '@openmates/ui/src/services/embedResolver';

/** How long a press waits for what is on this device, and how often it looks. */
const PATIENCE_MS = 5000;
const EVERY_MS = 200;

type Read = (embedId: string) => Promise<EmbedData | null>;

/**
 * `now` starts to fetch what is missing without waiting for it; `last` waits for that.
 * Null: it cannot be read, or the press no longer counts.
 */
export async function whenReadable(
	embedId: string,
	{ now, last }: { now: Read; last: Read },
	counts: () => boolean
): Promise<EmbedData | null> {
	const until = Date.now() + PATIENCE_MS;
	while (counts()) {
		const embed = await now(embedId);
		if (embed) return counts() ? embed : null;
		if (Date.now() >= until) {
			const fetched = await last(embedId);
			return counts() ? fetched : null;
		}
		await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
	}
	return null;
}
