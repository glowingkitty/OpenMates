// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { ALL_MEMORIES, appAddress, leafAllowed, parentRoute, plainTitle, type LeafPerson } from './leafRoutes';

const member: LeafPerson = { signedIn: true, restricted: false, selfHosted: false, admin: false };

describe('leafAllowed', () => {
	it('opens ordinary pages for a member and keeps server pages for admins', () => {
		expect(leafAllowed('billing/invoices', member)).toBe(true);
		expect(leafAllowed('server/stats', member)).toBe(false);
		expect(leafAllowed('server/stats', { ...member, admin: true })).toBe(true);
		expect(leafAllowed('logs', member)).toBe(false);
		expect(leafAllowed('logs', { ...member, admin: true })).toBe(true);
	});
	it('keeps a page closed whose choice is not saved', () => {
		expect(leafAllowed('privacy/auto-deletion/files', member)).toBe(false);
		expect(leafAllowed('privacy/auto-deletion/chats', member)).toBe(true);
	});
	it('never leads to a mate', () => {
		expect(leafAllowed('mates', member)).toBe(false);
		expect(leafAllowed('mates/someone', member)).toBe(false);
	});
	it('hides payment pages on a self-hosted server and the key page elsewhere', () => {
		expect(leafAllowed('billing/buy-credits', { ...member, selfHosted: true })).toBe(false);
		expect(leafAllowed('server/openmates-key', { ...member, admin: true })).toBe(false);
		expect(leafAllowed('server/openmates-key', { ...member, admin: true, selfHosted: true })).toBe(true);
	});
	it('keeps account pages closed in a pair session except the sessions', () => {
		const pair = { ...member, restricted: true };
		expect(leafAllowed('account/email', pair)).toBe(false);
		expect(leafAllowed('account/security/sessions', pair)).toBe(true);
		expect(leafAllowed('billing', pair)).toBe(false);
		for (const route of ['settings_memories', ALL_MEMORIES, 'settings_memories/create', 'memories/one']) expect(leafAllowed(route, pair)).toBe(false);
	});
	it('shows a signed-out visitor only the open pages', () => {
		const guest = { ...member, signedIn: false };
		expect(leafAllowed('interface/language', guest)).toBe(true);
		expect(leafAllowed('billing', guest)).toBe(false);
		expect(leafAllowed('pricing', guest)).toBe(true);
		expect(leafAllowed('pricing', member)).toBe(false);
	});
});

describe('route names', () => {
	it('gives the full list of memories an address of its own', () => {
		expect(appAddress(ALL_MEMORIES)).toBe('settings_memories');
		expect(appAddress('settings_memories/create')).toBe('settings_memories/create');
	});
	it('finds the page one level up', () => {
		expect(parentRoute('account/security/password')).toBe('account/security');
		expect(parentRoute('account')).toBeUndefined();
		expect(parentRoute('apps/mail/skill/send')).toBe('apps/mail');
	});
	it('writes a plain title', () => {
		expect(plainTitle('billing/auto-topup')).toBe('Auto topup');
		expect(plainTitle('settings_memories')).toBe('Settings memories');
	});
});
