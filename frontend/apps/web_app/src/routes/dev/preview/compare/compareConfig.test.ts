/**
 * Before/after compare page config (owner UI approval rule, 6 Dec 2026).
 */
import { describe, expect, it } from 'vitest';
import { adhocProposal, parseTheme, parseWidth, proposalSlug, sideUrl } from './compareConfig';

describe('compareConfig', () => {
	// contract-test: tooling
	it('builds the bare preview URL of one side with variant and props', () => {
		const url = sideUrl(
			{ component: 'projects/ProjectFolderPreview', variant: 'chatReplyProposal', props: { statusText: '9 files' } },
			{ theme: 'dark', width: 420 }
		);
		const parsed = new URL(url, 'https://example.org');
		expect(parsed.pathname).toBe('/dev/preview/projects/ProjectFolderPreview');
		expect(parsed.searchParams.get('chrome')).toBe('0');
		expect(parsed.searchParams.get('theme')).toBe('dark');
		expect(parsed.searchParams.get('width')).toBe('420');
		expect(parsed.searchParams.get('variant')).toBe('chatReplyProposal');
		expect(JSON.parse(parsed.searchParams.get('props') ?? '{}')).toEqual({ statusText: '9 files' });
	});

	// contract-test: tooling
	it('refuses paths that leave the components folder', () => {
		expect(() => sideUrl({ component: '../secrets' }, { theme: 'light', width: 600 })).toThrow();
		expect(() => sideUrl({ component: 'a?b=1' }, { theme: 'light', width: 600 })).toThrow();
	});

	// contract-test: tooling
	it('reads the proposal slug from a manifest glob key', () => {
		expect(proposalSlug('/../../packages/ui/src/components/ui-proposals/folder-card/proposal.ts')).toBe('folder-card');
		expect(proposalSlug('/../../packages/ui/src/components/ui-proposals/types.ts')).toBeNull();
	});

	// contract-test: tooling
	it('builds an adhoc proposal from URL parameters', () => {
		const params = new URLSearchParams({
			before: 'projects/ProjectFolderPreview',
			after: 'projects/ProjectFolderPreview',
			afterVariant: 'chatReplyProposal',
			afterProps: '{"statusText":"9 files"}'
		});
		const proposal = adhocProposal(params);
		expect(proposal.before).toEqual({ component: 'projects/ProjectFolderPreview' });
		expect(proposal.after).toEqual({
			component: 'projects/ProjectFolderPreview',
			variant: 'chatReplyProposal',
			props: { statusText: '9 files' }
		});
		expect(() => adhocProposal(new URLSearchParams())).toThrow();
		expect(() => adhocProposal(new URLSearchParams({ after: 'a', afterProps: '[1]' }))).toThrow();
	});

	// contract-test: tooling
	it('parses theme and width with safe defaults', () => {
		expect(parseTheme('dark')).toBe('dark');
		expect(parseTheme('neon')).toBe('light');
		expect(parseWidth('500', 600)).toBe(500);
		expect(parseWidth('99999', 600)).toBe(600);
		expect(parseWidth(null, 600)).toBe(600);
	});
});
