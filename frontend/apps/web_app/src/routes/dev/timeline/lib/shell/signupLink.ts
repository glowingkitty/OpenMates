/**
 * The address `/#signup/<step>` (a mail, a page of the website) asks for the sign-up at that step.
 * Only the name of a step is taken from it: letters, digits, `-` and `_`.
 */
export function signupStepOf(hash: string): string | null {
	const match = /^#signup\/([A-Za-z0-9_-]+)$/.exec(hash);
	return match ? match[1] : null;
}
