/**
 * Whether the server has confirmed who is signed in on this page. The stored cards show before its
 * answer; what a person sends meanwhile waits here for it. Kept apart from session.svelte.ts so the
 * send path can ask without loading the sign-in.
 */
let answer: Promise<boolean> = Promise.resolve(true);

/** The sign-in is being checked from now on; call the result with what came of it. */
export function askServer(): (confirmed: boolean) => void {
	let settle: (confirmed: boolean) => void = () => undefined;
	answer = new Promise((resolve) => (settle = resolve));
	return settle;
}

/** Resolves when the running check is over: true when the person is signed in. */
export const signInConfirmed = (): Promise<boolean> => answer;
