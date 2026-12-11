/** Collect post-admission detail data without changing how replies are sealed. */
// figma-visual-proof: not-required. This module prepares existing request metadata.
import { collectDesignSource } from './designSourceForTurn';
import type { reservePreparedProjectInventory } from './earlyProjectRoutingForSend';
import type { AdmittedProjectFocus } from './preflightAcknowledgement';
import { getActiveProjectFocus, type PreparedPersonalProjectInventory } from './projectService';
import type { CustomRuleDocument } from '../utils/ruleDocuments';

/** Metadata-only Memory catalog; a catalog failure must not block sending the message. */
export async function collectMemoryCatalogForSend(
	projectDocuments: ReadonlyArray<CustomRuleDocument>
		| Promise<ReadonlyArray<CustomRuleDocument>>,
): Promise<Array<Record<string, unknown>>> {
	try {
		const { collectMemoryCatalog } = await import("./ruleDocumentService");
		return (await collectMemoryCatalog(projectDocuments)) as unknown as Array<Record<string, unknown>>;
	} catch (error) {
		console.warn("[ChatSyncService:Senders] Memory catalog unavailable", error);
		return [];
	}
}

/** Let routing dispatch while the fresh Personal inventory check is in flight. */
export function preparedProjectInventoryForDetails(
	chatId: string,
	admitted: AdmittedProjectFocus | null | undefined,
	take: ReturnType<typeof reservePreparedProjectInventory> | undefined,
	recordPhase: (phase: string) => void,
): Promise<PreparedPersonalProjectInventory | null> {
	const prepared = admitted && take?.take();
	if (!prepared || !admitted) return Promise.resolve(null);
	recordPhase('project_inventory_verify_begin');
	return import('./projectSendInventory').then(({ confirmPreparedProjectInventory }) =>
		confirmPreparedProjectInventory(chatId, admitted, prepared),
	).then((verified) => {
		recordPhase(verified ? 'project_inventory_verified' : 'project_inventory_stale');
		return verified;
	}, () => {
		recordPhase('project_inventory_verify_failed');
		return null;
	});
}

/** Record elapsed preparation stages without retaining context values. */
export async function observeSelectionDetailsStage<T>(
	recordPhase: (phase: string) => void, stage: string, work: Promise<T>,
): Promise<T> {
	try {
		return await work;
	} finally {
		recordPhase(`selection_details_${stage}_settled`);
	}
}

/** Only clear the Project document collectors when every possible path is an ordinary root filename. */
function hasOnlyOrdinaryRootFiles(confirmed: PreparedPersonalProjectInventory): boolean {
	return confirmed.contents.folders.length === 0 && confirmed.contents.items.every(({ metadata, displayName }) =>
		[metadata.path, metadata.display_path, metadata.file_path, metadata.filename, displayName].every(value =>
			value === null || value === undefined || value === ''
			|| (typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(value)),
		)
	);
}

export async function collectProjectSendContextDetails(
	chatId: string,
	text: string,
	isCurrent: () => boolean,
	prepared: Promise<PreparedPersonalProjectInventory | null>,
	recordPhase: (phase: string) => void,
) {
	const [context, { collectCustomRuleDocuments }, { createProjectSendInventory }, confirmed] = await Promise.all([
		import('./agenticProjectContextService'),
		import('./ruleDocumentService'),
		import('./projectSendInventory'),
		prepared,
	]);
	if (!isCurrent()) throw new Error('Post-admission details owner changed.');
	recordPhase('selection_details_collect_begin');
	const sharedFocus = observeSelectionDetailsStage(recordPhase, 'focus',
		confirmed ? Promise.resolve(confirmed.focus) : getActiveProjectFocus(chatId),
	);
	void sharedFocus.catch(() => undefined);
	const initialFocus = async () => isCurrent() ? await sharedFocus : null;
	const inventory = createProjectSendInventory(chatId, confirmed);
	const noProjectDocuments = !!confirmed && hasOnlyOrdinaryRootFiles(confirmed);
	if (noProjectDocuments) recordPhase('selection_details_confirmed_root_inventory');
	const memoryDocuments = observeSelectionDetailsStage(recordPhase, 'memory_documents',
		noProjectDocuments ? Promise.resolve([]) : collectCustomRuleDocuments({ chatId, initialFocus, inventory }),
	);
	const emptyGuidance: Awaited<ReturnType<typeof context.collectProjectGuidanceForRequest>> = [[], [], []];
	const [memoryDocs, memoryCatalog, [focusCatalog, focusDocs, projectDocs], designSource] = await Promise.all([
		memoryDocuments,
		observeSelectionDetailsStage(recordPhase, 'memory_catalog', collectMemoryCatalogForSend(memoryDocuments)),
		observeSelectionDetailsStage(recordPhase, 'project_guidance',
			noProjectDocuments ? Promise.resolve(emptyGuidance)
				: context.collectProjectGuidanceForRequest({ chatId, text, initialFocus, inventory }),
		),
		observeSelectionDetailsStage(recordPhase, 'design_source', collectDesignSource(text, chatId)),
	]);
	return { memoryDocs, memoryCatalog, focusCatalog, focusDocs, projectDocs, designSource, inventory };
}

/**
 * The selection `details` context of one turn. Shared by the separate
 * `chat_turn_context_ready` frame and the details carried inside
 * `chat_turn_admit` (inlineAdmitDetails.ts), so both send the same values.
 * Stale Project data keeps only the personal Memories.
 */
export function selectionDetailsContext(parts: {
	tasks: readonly unknown[];
	plan: unknown;
	routedAccounts: { directory?: readonly unknown[]; tokenRefs?: readonly unknown[] } | null | undefined;
	project: Awaited<ReturnType<typeof collectProjectSendContextDetails>>;
	focusCatalogMetadata: (catalog: Awaited<ReturnType<typeof collectProjectSendContextDetails>>['focusCatalog']) => unknown[];
}): Record<string, unknown> {
	const { memoryDocs, memoryCatalog, focusCatalog, focusDocs, projectDocs, designSource, inventory } = parts.project;
	const current = !inventory.isStale();
	return {
		related_task_candidates: parts.tasks.slice(0, 60),
		project_focus_catalog: current ? parts.focusCatalogMetadata(focusCatalog) : [],
		...(parts.plan ? { accepted_plan_context: parts.plan } : {}),
		connected_account_directory: parts.routedAccounts?.directory ?? [],
		custom_memory_documents: (current ? memoryDocs : memoryDocs.filter(item => item.source === "personal")).slice(0, 24),
		memory_catalog: current ? memoryCatalog : memoryCatalog.filter(item => item.source === "personal"),
		project_focus_documents: current ? focusDocs.slice(0, 8) : [],
		project_context_documents: current ? projectDocs.slice(0, 20) : [],
		connected_account_token_refs: parts.routedAccounts?.tokenRefs ?? [],
		...(designSource ? { design_source: designSource } : {}),
	};
}
