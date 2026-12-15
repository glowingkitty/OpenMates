/**
 * Before/after comparison for the owner's UI approval rule (6 Dec 2026).
 *
 * `/dev/preview/compare/<slug>` shows a proposal from
 * `packages/ui/src/components/ui-proposals/<slug>/proposal.ts`;
 * `/dev/preview/compare/adhoc?before=<path>&after=<path>` compares any two
 * preview paths without a manifest. Each side is the ordinary bare preview page
 * (`/dev/preview/<path>?chrome=0`) in an iframe, so fixtures, variants, props,
 * theme and width behave exactly as on a single preview.
 * Flow: docs/architecture/frontend/ui-approval.md.
 */
import type { UiProposal, UiProposalSide } from '@repo/ui/components/ui-proposals/types';

export const DEFAULT_WIDTH = 600;
export const DEFAULT_HEIGHT = 640;
export const ADHOC_SLUG = 'adhoc';
/** Padding of the bare preview canvas (`.capture-mode .preview-container`) per side. */
export const CAPTURE_CANVAS_PADDING = 32;
const PATH_RE = /^[A-Za-z0-9_/-]+$/;

export interface CompareOptions {
	theme: 'light' | 'dark';
	width: number;
}

/** The bare preview URL that renders one side. */
export function sideUrl(side: UiProposalSide, options: CompareOptions): string {
	if (!PATH_RE.test(side.component) || side.component.includes('..')) {
		throw new Error(`Invalid component path: ${side.component}`);
	}
	const params = new URLSearchParams({ chrome: '0', theme: options.theme, width: String(options.width) });
	if (side.variant) params.set('variant', side.variant);
	if (side.props && Object.keys(side.props).length > 0) params.set('props', JSON.stringify(side.props));
	return `/dev/preview/${side.component}?${params.toString()}`;
}

/** Slug of a proposal manifest glob key (`.../ui-proposals/<slug>/proposal.ts`). */
export function proposalSlug(globKey: string): string | null {
	const match = /\/ui-proposals\/([^/]+)\/proposal\.ts$/.exec(globKey);
	return match ? match[1] : null;
}

function parseSide(params: URLSearchParams, prefix: 'before' | 'after'): UiProposalSide | null {
	const component = params.get(prefix);
	if (!component) return null;
	const side: UiProposalSide = { component };
	const variant = params.get(`${prefix}Variant`);
	if (variant) side.variant = variant;
	const props = params.get(`${prefix}Props`);
	if (props) {
		const parsed: unknown = JSON.parse(props);
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
			throw new Error(`${prefix}Props must be a JSON object`);
		}
		side.props = parsed as Record<string, unknown>;
	}
	return side;
}

/** A proposal described only by URL parameters (`after` is required). */
export function adhocProposal(params: URLSearchParams): UiProposal {
	const after = parseSide(params, 'after');
	if (!after) throw new Error('The adhoc comparison needs ?after=<component path>');
	return {
		title: params.get('title') || `Compare ${after.component}`,
		summary: params.get('summary') || '',
		reuses: [],
		before: parseSide(params, 'before'),
		after
	};
}

export function parseTheme(value: string | null): 'light' | 'dark' {
	return value === 'dark' ? 'dark' : 'light';
}

export function parseWidth(value: string | null, fallback: number): number {
	const width = Number(value);
	return Number.isInteger(width) && width >= 240 && width <= 1600 ? width : fallback;
}
