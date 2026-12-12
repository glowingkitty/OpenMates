// figma-visual-proof: not-required. Redirect-only route load; no rendered UI changes.
/**
 * /new and /new/{doc,sheet,slides,code} open Project quick-create in the root shell.
 * A universal load (not +page.server.ts): the self-hosted web app is a static build
 * without a server, so a server-only load answered client navigation with the HTML
 * shell instead of __data.json and the page failed with a 500.
 */
import { error, redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
	const kind = params.kind;
	if (kind && !['doc', 'sheet', 'slides', 'code'].includes(kind)) error(404, 'Unknown file type');
	redirect(307, `/#projects&quick-create=${kind ?? 'choose'}`);
};
