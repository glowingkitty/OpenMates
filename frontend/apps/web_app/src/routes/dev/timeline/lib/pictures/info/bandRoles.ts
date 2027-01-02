/** Which colour each further part of a large picture has. */
import type { Colours, Role } from './colours';

const TURN: Role[] = ['c', 'd', 'a', 'b'];

/**
 * The colours in turn, beginning with the one at `from`. In a project's colours two roles can look
 * the same; such a one is passed over, so that two neighbours never run together. `before` is the
 * ground of the part above the first one.
 */
export function bandRoles(colours: Colours, count: number, from: number, before?: string): Role[] {
	const roles: Role[] = [];
	let above = before;
	for (let i = 0; i < count; i++) {
		const turn = TURN.map((_, n) => TURN[(i + from + n + TURN.length) % TURN.length]);
		const role = turn.find((name) => colours[name].bg !== above) ?? turn[0];
		roles.push(role);
		above = colours[role].bg;
	}
	return roles;
}
