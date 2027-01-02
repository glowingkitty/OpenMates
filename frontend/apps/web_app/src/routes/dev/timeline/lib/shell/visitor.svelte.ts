/**
 * Someone without an account. They see the timeline with their own free chats, which the current
 * app keeps on this device only (`anonymousChatStorage`), and they ask through the current app's
 * own guest sending: its free limit, its check for private details and its rules on who may ask
 * without an account (mayVisit.ts) all apply unchanged. What needs an account leads to the login.
 * State only, without imports, because the data and the input read it too.
 */
export const visitor = $state({
	/** Nobody is signed in, and the timeline is open all the same. */
	here: false,
	/** The line above the field when only an account helps; a tap on it leads to the login. */
	refused: null as string | null
});

/** Only an account helps here; trying again would not. The reason is shown as it is. */
export class NeedsAccountError extends Error {
	constructor(reason: string) {
		super(reason);
		this.name = 'NeedsAccountError';
		visitor.refused = reason;
	}
}
