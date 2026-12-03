// figma-visual-proof: not-required. This endpoint redirects into the Projects surface.
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	const kind = params.kind;
	if (kind && !['doc', 'sheet', 'slides', 'code'].includes(kind)) error(404, 'Unknown file type');
	redirect(307, `/#projects&quick-create=${kind ?? 'choose'}`);
};
