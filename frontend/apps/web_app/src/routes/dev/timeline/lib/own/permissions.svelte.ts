/**
 * What runs without asking again (area E): the workflows that start by themselves, read from the
 * workflow store. The account's yes or no to running code in the cloud is not read here: the
 * shared core answers it only to a session the current app's main page starts, never on this page
 * (`not_admitted`), so no row for it is shown rather than one that could be wrong.
 */
import { wf } from '../data/workflows.svelte';

/** Workflows that start by themselves; drafts and manual-only ones never act alone. */
export const runsAlone = () =>
	wf.list.filter((w) => w.trigger_summary && w.trigger_summary !== 'draft' && w.trigger_summary !== 'manual_trigger');
