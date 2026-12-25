/**
 * One queue for everything the timeline reads ahead of the user (last messages of a chat,
 * embeds), so a long scroll never turns into a burst of requests: few at a time, a small gap
 * between two starts, what was asked last goes first unless it can wait, nothing starts while the
 * page flies past, and after a failure the server gets a rest. No knowledge of chats: it only runs jobs.
 * A job must not wait for another job of the same queue, it would hold the place that one needs.
 */
export interface QueueRules {
	atOnce: number;
	/** Time between two starts, on average also for what cannot wait. */
	gapMs: number;
	/** So many starts of what cannot wait may come early; the others wait until that is made up for. */
	early: number;
	/** Rest after a failed job; doubles with every further failure in a row. */
	restMs: number;
	maxRestMs: number;
	/** False for a failure that says nothing about the server's health (a refusal). */
	needsRest: (error: unknown) => boolean;
}

interface Waiter {
	resolve: (value: unknown) => void;
	reject: (reason: unknown) => void;
	canWait: (() => boolean) | undefined;
}

interface Job {
	key: string | null;
	run: () => Promise<unknown>;
	waiters: Set<Waiter>;
}

export class ReadQueue {
	#rules: QueueRules;
	/** The last one that cannot wait is started first, else the last one. */
	#waiting: Job[] = [];
	#byKey = new Map<string, Job>();
	#running = 0;
	/** Nothing starts before: scrolling, or the server rests. */
	#heldUntil = 0;
	/** When all starts so far keep the time between two starts. */
	#onPace = 0;
	#failures = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(rules: QueueRules) {
		this.#rules = rules;
	}

	/**
	 * Runs `run` when its turn comes. Equal keys share one run. Undefined when `signal` was
	 * aborted first: a waiting job nobody wants any more never starts, a started one finishes
	 * unseen. Rejects with the job's own error. `canWait` is asked anew at every start: while it is
	 * true for all who want the job, the others go first.
	 */
	add<T>(run: () => Promise<T>, signal?: AbortSignal, key: string | null = null, canWait?: () => boolean): Promise<T | undefined> {
		if (signal?.aborted) return Promise.resolve(undefined);
		let job = key === null ? undefined : this.#byKey.get(key);
		if (!job) {
			job = { key, run, waiters: new Set() };
			if (key !== null) this.#byKey.set(key, job);
			this.#waiting.push(job);
		} else if (this.#waiting.includes(job)) {
			this.#remove(job);
			this.#waiting.push(job);
		}
		const mine = job;
		return new Promise<T | undefined>((resolve, reject) => {
			const done = (): void => {
				mine.waiters.delete(waiter);
				signal?.removeEventListener('abort', stop);
			};
			const waiter: Waiter = {
				resolve: (value) => (done(), resolve(value as T)),
				reject: (reason) => (done(), reject(reason)),
				canWait
			};
			const stop = (): void => {
				done();
				if (mine.waiters.size === 0 && this.#waiting.includes(mine)) {
					this.#remove(mine);
					this.#forget(mine);
				}
				resolve(undefined);
			};
			mine.waiters.add(waiter);
			signal?.addEventListener('abort', stop);
			this.#pump();
		});
	}

	/** Nothing new starts for `ms` from now. Started jobs finish. */
	hold(ms: number): void {
		this.#heldUntil = Math.max(this.#heldUntil, Date.now() + ms);
		this.#pump();
	}

	#remove(job: Job): void {
		this.#waiting = this.#waiting.filter((j) => j !== job);
	}

	#forget(job: Job): void {
		if (job.key !== null && this.#byKey.get(job.key) === job) this.#byKey.delete(job.key);
	}

	#pump(): void {
		clearTimeout(this.#timer);
		if (this.#waiting.length === 0 || this.#running >= this.#rules.atOnce) return;
		const { gapMs, early } = this.#rules;
		const now = Date.now();
		const pressing = this.#heldUntil > now ? undefined : this.#waiting.findLast((j) => [...j.waiters].some((w) => !w.canWait?.()));
		const wait = Math.max(this.#heldUntil, this.#onPace - (pressing ? early * gapMs : 0)) - now;
		if (wait > 0) {
			// What can wait now may be looked at before its turn comes.
			this.#timer = setTimeout(() => this.#pump(), Math.min(wait, gapMs));
			return;
		}
		const job = pressing ?? this.#waiting.at(-1);
		if (!job) return;
		this.#remove(job);
		this.#running += 1;
		this.#onPace = Math.max(this.#onPace, now) + gapMs;
		void this.#start(job);
		this.#pump();
	}

	async #start(job: Job): Promise<void> {
		try {
			const value = await job.run();
			this.#failures = 0;
			this.#forget(job);
			for (const w of [...job.waiters]) w.resolve(value);
		} catch (error) {
			this.#forget(job);
			if (this.#rules.needsRest(error)) {
				this.hold(Math.min(this.#rules.restMs * 2 ** this.#failures++, this.#rules.maxRestMs));
			}
			for (const w of [...job.waiters]) w.reject(error);
		} finally {
			this.#running -= 1;
			this.#pump();
		}
	}
}
