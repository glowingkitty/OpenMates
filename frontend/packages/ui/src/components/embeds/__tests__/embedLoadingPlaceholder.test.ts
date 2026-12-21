/**
 * Embed loading placeholder (TASK-3650): holds the result card's size in an embed slot
 * until the preview mounts, comes back when a renderer clears its slot while waiting
 * for data, and leaves the flow over the card when it fades out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachEmbedLoadingPlaceholder } from '../embedLoadingPlaceholder';

const PLACEHOLDER = '[data-testid="embed-loading-placeholder"]';
const HOST = '[data-testid="embed-loading-placeholder-host"]';

async function mutationsSettled(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

function card(): HTMLElement {
	const element = document.createElement('div');
	element.dataset.testid = 'embed-preview';
	return element;
}

describe('attachEmbedLoadingPlaceholder', () => {
	let slot: HTMLElement;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'performance'] });
		slot = document.createElement('div');
		document.body.appendChild(slot);
	});

	afterEach(() => {
		slot.remove();
		vi.useRealTimers();
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('holds the fixed card size in an empty slot', () => {
		attachEmbedLoadingPlaceholder(slot);
		const host = slot.querySelector<HTMLElement>(HOST);
		expect(slot.querySelector(PLACEHOLDER)).not.toBeNull();
		expect(host?.style.width).toBe('300px');
		expect(host?.style.height).toBe('200px');
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('gives way at once to a card that arrives right away (cached chat)', async () => {
		attachEmbedLoadingPlaceholder(slot);
		slot.appendChild(card());
		await mutationsSettled();
		expect(slot.querySelector(HOST)).toBeNull();
		expect(slot.children).toHaveLength(1);
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('fades out over a late card without taking space next to it', async () => {
		attachEmbedLoadingPlaceholder(slot);
		vi.advanceTimersByTime(400);
		slot.appendChild(card());
		await mutationsSettled();
		const host = slot.querySelector<HTMLElement>(HOST);
		expect(host).not.toBeNull();
		expect(host?.style.position).toBe('absolute');
		expect(slot.style.position).toBe('relative');
		vi.advanceTimersByTime(400);
		expect(slot.querySelector(HOST)).toBeNull();
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('comes back when a renderer clears the slot while it waits for data', async () => {
		attachEmbedLoadingPlaceholder(slot);
		slot.innerHTML = '';
		await mutationsSettled();
		expect(slot.querySelector(PLACEHOLDER)).not.toBeNull();
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('restores a detached slot once when a renderer clears it', async () => {
		slot.remove();
		const detach = attachEmbedLoadingPlaceholder(slot);
		const prepend = vi.spyOn(slot, 'prepend');
		try {
			slot.replaceChildren();
			await mutationsSettled();
			expect(prepend).toHaveBeenCalledOnce();
			expect(slot.querySelector(PLACEHOLDER)).not.toBeNull();
		} finally {
			prepend.mockRestore();
			detach();
		}
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('adds nothing to a slot that already shows its card', () => {
		slot.appendChild(card());
		attachEmbedLoadingPlaceholder(slot);
		expect(slot.querySelector(HOST)).toBeNull();
	});

	// contract-test: direct surface=gui.web assertions=chats.rendering.embed-loading-placeholder
	it('is removed at once when detached (error or teardown)', () => {
		const detach = attachEmbedLoadingPlaceholder(slot);
		detach();
		expect(slot.querySelector(HOST)).toBeNull();
	});
});
