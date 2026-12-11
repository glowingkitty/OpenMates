/**
 * Worker-side host of the web Direct-chat keys (spec: specifications/features/teams
 * #teams.direct-chat.post-quantum-envelopes). The account identity (X25519 plus the
 * X-Wing key), envelope sealing/opening and the OMDM1 to OMDM2 upgrade all run in the
 * shared Rust core (`WebDirectChat`); this host only keeps one unlocked identity per
 * account in the Worker's WASM memory and forwards JSON. HTTP stays on the page.
 * No protocol or crypto logic lives here.
 */
export interface RustDirectChat {
	key_id(): string;
	public_key(): string;
	pq_key_id(): string | undefined;
	own_hash(): string;
	open_chat_key(teamId: string, rowJson: string): Uint8Array;
	open_envelope(teamId: string, chatId: string, envelope: string): Uint8Array;
	seal_new_chat(teamId: string, recipientHash: string, recipientJson: string): RustNewDirectChat;
	verify_created(teamId: string, chatId: string, chatJson: string, chatKey: Uint8Array): void;
	plan_upgrade(teamId: string, rowJson: string): string;
	verify_upgrade(teamId: string, v1RowJson: string, v2RowJson: string): void;
	free?(): void;
}
export interface RustNewDirectChat {
	readonly chat_id: string;
	readonly body_json: string;
	chat_key(): Uint8Array;
	free?(): void;
}
export interface RustDirectChatBinding {
	WebDirectChat: {
		enrolment_bodies(master: CryptoKey, recordJson?: string): Promise<string>;
		open(master: CryptoKey, accountId: string, recordJson: string): Promise<RustDirectChat>;
	};
}

/** Identity unlock input: the account's master key and the server's `key` record (JSON). */
export interface DirectChatUnlock { master: CryptoKey; accountId: string; record: string }

export type DirectChatCall =
	| { action: 'enrolment'; master: CryptoKey; record: string | null }
	| { action: 'unlock'; unlock: DirectChatUnlock }
	| { action: 'chat_key'; unlock: DirectChatUnlock; teamId: string; row: string }
	| { action: 'envelope'; unlock: DirectChatUnlock; teamId: string; chatId: string; envelope: string }
	| { action: 'seal'; unlock: DirectChatUnlock; teamId: string; recipientHash: string; recipient: string }
	| { action: 'verify_created'; unlock: DirectChatUnlock; teamId: string; chatId: string; chat: string; chatKey: Uint8Array }
	| { action: 'plan_upgrade'; unlock: DirectChatUnlock; teamId: string; row: string }
	| { action: 'verify_upgrade'; unlock: DirectChatUnlock; teamId: string; v1Row: string; v2Row: string };

export interface DirectChatIdentityInfo { keyId: string; publicKey: string; pqKeyId: string | null; ownHash: string }
export interface DirectChatSealed { chatId: string; body: string; chatKey: Uint8Array }

export interface DirectChatHost {
	run(call: DirectChatCall): Promise<unknown>;
	dispose(): void;
}

export function createDirectChatHost(binding: unknown): DirectChatHost {
	const unlocked = new Map<string, { record: string; chat: RustDirectChat }>();
	const rust = () => {
		const found = (binding as Partial<RustDirectChatBinding> | null)?.WebDirectChat;
		if (!found || typeof found.open !== 'function') throw 'unavailable';
		return found;
	};
	async function identity(unlock: DirectChatUnlock): Promise<RustDirectChat> {
		const held = unlocked.get(unlock.accountId);
		if (held && held.record === unlock.record) return held.chat;
		const chat = await rust().open(unlock.master, unlock.accountId, unlock.record);
		unlocked.delete(unlock.accountId);
		held?.chat.free?.();
		unlocked.set(unlock.accountId, { record: unlock.record, chat });
		return chat;
	}
	return {
		async run(call) {
			if (call.action === 'enrolment') {
				if (typeof rust().enrolment_bodies !== 'function') throw 'unavailable';
				return rust().enrolment_bodies(call.master, call.record ?? undefined);
			}
			const chat = await identity(call.unlock);
			switch (call.action) {
				case 'unlock': return {
					keyId: chat.key_id(), publicKey: chat.public_key(), pqKeyId: chat.pq_key_id() ?? null, ownHash: chat.own_hash(),
				} satisfies DirectChatIdentityInfo;
				case 'chat_key': return chat.open_chat_key(call.teamId, call.row);
				case 'envelope': return chat.open_envelope(call.teamId, call.chatId, call.envelope);
				case 'seal': {
					const sealed = chat.seal_new_chat(call.teamId, call.recipientHash, call.recipient);
					try { return { chatId: sealed.chat_id, body: sealed.body_json, chatKey: sealed.chat_key() } satisfies DirectChatSealed; }
					finally { sealed.free?.(); }
				}
				case 'verify_created': chat.verify_created(call.teamId, call.chatId, call.chat, call.chatKey); return true;
				case 'plan_upgrade': return JSON.parse(chat.plan_upgrade(call.teamId, call.row));
				case 'verify_upgrade': chat.verify_upgrade(call.teamId, call.v1Row, call.v2Row); return true;
			}
		},
		dispose() {
			for (const held of unlocked.values()) held.chat.free?.();
			unlocked.clear();
		},
	};
}
