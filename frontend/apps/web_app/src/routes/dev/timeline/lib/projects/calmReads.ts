/**
 * Keeps the timeline interface from flooding the server with project reads: at most four run at
 * once, four start in a second, and each file is read once. The existing file preview asks again
 * whenever any result anywhere becomes available; without this every tile on the page would send its request again each time.
 */

/**
 * Runs the jobs given to it: at most `limit` at a time, `gapMs` between two starts. Jobs marked
 * `first` (what is on the screen now) go before the waiting ones, else the order is kept.
 */
export function limiter(limit: number, gapMs = 0): <T>(job: () => Promise<T>, first?: boolean) => Promise<T> {
	const waiting: (() => void)[] = [];
	let running = 0;
	let nextStart = 0;
	return async (job, first = false) => {
		if (running >= limit) await new Promise<void>((go) => (first ? waiting.unshift(go) : waiting.push(go)));
		else running += 1;
		try {
			const now = Date.now();
			const start = Math.max(now, nextStart);
			nextStart = start + gapMs;
			if (start > now) await new Promise((go) => setTimeout(go, start - now));
			return await job();
		} finally {
			// The place is handed on directly, so nobody can slip in between.
			const next = waiting.shift();
			if (next) next();
			else running -= 1;
		}
	};
}

/** Remembers the answer per key; a failed read is asked again only after `retryMs`. */
export function readOnce<T>(retryMs: number, now: () => number = Date.now) {
	const known = new Map<string, { answer: Promise<T>; failedAt?: number }>();
	const once = (key: string, read: () => Promise<T>): Promise<T> => {
		const entry = known.get(key);
		if (entry && (entry.failedAt === undefined || now() - entry.failedAt < retryMs)) return entry.answer;
		const fresh: { answer: Promise<T>; failedAt?: number } = { answer: read() };
		known.set(key, fresh);
		fresh.answer.catch(() => {
			fresh.failedAt = now();
		});
		return fresh.answer;
	};
	return Object.assign(once, { clear: () => known.clear() });
}

/** The one queue for all reads of project contents and project files. */
export const calmly = limiter(4, 250);

/** Calls `onNear` once, when the element comes within a screen's reach. */
export function near(node: Element, onNear: () => void): { destroy: () => void } {
	const seen = new IntersectionObserver(
		(entries) => {
			if (!entries.some((e) => e.isIntersecting)) return;
			seen.disconnect();
			onNear();
		},
		{ rootMargin: '300px' }
	);
	seen.observe(node);
	return { destroy: () => seen.disconnect() };
}
