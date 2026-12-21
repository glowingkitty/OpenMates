/**
 * UI proposals: the review sandbox of the owner's UI approval rule (6 Dec 2026).
 *
 * Every new UI component and every change to how an existing one looks is first
 * put here as `ui-proposals/<slug>/proposal.ts` (plus, for a change, an edited
 * copy of the component such as `After.svelte`) and reviewed by Marco on
 * `/dev/preview/compare/<slug>`, which shows before and after side by side with
 * realistic data. Files in this folder never need approval and must never be
 * imported by product code (scripts/ui_approval_guard.py refuses both the
 * import and an unapproved product change). Reuse existing components first.
 * Flow: docs/architecture/frontend/ui-approval.md.
 */

/** One side of the comparison: a component path as used by /dev/preview. */
export interface UiProposalSide {
	/** Path below `packages/ui/src/components/` without `.svelte`, e.g. `projects/ProjectFolderPreview`. */
	component: string;
	/** Named variant of the component's `.preview.ts`; default fixture when omitted. */
	variant?: string;
	/** Realistic props merged over the fixture (kept small: they travel in the URL). */
	props?: Record<string, unknown>;
}

export interface UiProposalCapture {
	url: string;
	width: number;
	top?: number;
}

export interface UiProposal {
	/** Short title Marco sees on the review page. */
	title: string;
	/** What changes and why, one or two sentences. */
	summary: string;
	/** Existing components this proposal reuses (the reuse-first rule). */
	reuses: string[];
	/** The current component, or `null` for a new component or a simulator-only proposal. */
	before: UiProposalSide | null;
	/** Capture of the current UI when the baseline is provided as an image. */
	beforeCapture?: UiProposalCapture;
	/** The proposed look: usually `ui-proposals/<slug>/After`. */
	after: UiProposalSide;
	/** Capture linked to the interactive proposed component. */
	afterCapture?: UiProposalCapture;
	/** Viewport width of each side in px (default 600). */
	width?: number;
	/** Height of each side in px (default 640). */
	height?: number;
	/** Simulator screenshots of the Apple version (imported image URLs). */
	apple?: { before?: string; after?: string };
}
