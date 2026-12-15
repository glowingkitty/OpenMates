/**
 * Text-independent preparation of voice-call turns (Rust core builds only).
 * No partial transcript is used to prepare the ordinary privacy snapshot.
 * The final transcript alone admits an encrypted turn.
 */
import type { CoreVoiceTurn, EarlyVoiceTurn } from './rustCore/voice/voiceTurnDelivery';

type Delivery = Pick<typeof import('./rustCore/voice/voiceTurnDelivery'),
	'prepareVoiceTurnThroughCore' | 'discardEarlyVoiceTurn'>;
const EARLY_TURNS_ENABLED: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === '1';
// Leave time for delivery under the server's 30-second privacy receipt lifetime.
const EARLY_CONTEXT_MAX_AGE_MS = 10_000;

// Behind the flag so flag-off builds emit no Rust core chunk.
const loadDelivery = (): Promise<Delivery> => EARLY_TURNS_ENABLED
	? import('./rustCore/voice/voiceTurnDelivery')
	: Promise.reject(new Error('rust_core_off'));

export class VoiceCallEarlyTurns {
	private early = new Map<string, { startedAt: number; prepared: Promise<EarlyVoiceTurn> }>();

	constructor(private readonly enabled = EARLY_TURNS_ENABLED, private readonly load = loadDelivery,
		private readonly now = () => performance.now()) {}

	/** Start preparing `turnId`; any other prepared turn is dropped first. */
	hint(chatId: string, turnId: string, enter?: CoreVoiceTurn['enter']): void {
		if (!this.enabled) return;
		const startedAt = this.now();
		const existing = this.early.get(turnId);
		if (existing && startedAt - existing.startedAt < EARLY_CONTEXT_MAX_AGE_MS) return;
		for (const id of [...this.early.keys()]) this.withdraw(id);
		const prepared = this.load()
			.then((delivery) => enter
				? delivery.prepareVoiceTurnThroughCore(chatId, turnId, enter)
				: delivery.prepareVoiceTurnThroughCore(chatId, turnId));
		// An early failure only means the final send prepares again.
		prepared.catch(() => undefined);
		this.early.set(turnId, { startedAt, prepared });
	}

	/** Continued speech: drop the preparation of `turnId`. */
	withdraw(turnId: string): void {
		const prepared = this.early.get(turnId);
		if (!prepared) return;
		this.early.delete(turnId);
		void this.load().then((delivery) => delivery.discardEarlyVoiceTurn(prepared.prepared));
	}

	/** Hand the preparation of `turnId` to its final send (at most once). */
	take(turnId: string): Promise<EarlyVoiceTurn> | undefined {
		const prepared = this.early.get(turnId);
		if (!prepared) return undefined;
		if (this.now() - prepared.startedAt >= EARLY_CONTEXT_MAX_AGE_MS) {
			this.withdraw(turnId);
			return undefined;
		}
		this.early.delete(turnId);
		return prepared.prepared;
	}

	/** Hangup or a new attempt: drop every preparation. */
	clear(): void {
		for (const id of [...this.early.keys()]) this.withdraw(id);
	}
}
