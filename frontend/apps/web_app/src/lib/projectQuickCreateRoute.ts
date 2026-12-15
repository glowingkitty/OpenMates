export type QuickCreateKind = 'choose' | 'document' | 'sheet' | 'slides' | 'code';

export function readQuickCreateKind(hash: string): QuickCreateKind | null {
	const fragment = hash.replace(/^#\/?/, '');
	if (!fragment.startsWith('projects&') && !fragment.startsWith('project-id=')) return null;
	const kind = new URLSearchParams(fragment).get('quick-create');
	if (kind === 'doc') return 'document';
	return kind === 'choose' || kind === 'sheet' || kind === 'slides' || kind === 'code' ? kind : null;
}
