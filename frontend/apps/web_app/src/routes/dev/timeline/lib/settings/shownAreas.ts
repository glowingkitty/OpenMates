/**
 * Areas of Settings that stay out of sight while a part of them still opens the current app: no row
 * here may lead into the old look, only "All other settings" does. Everything left out is reached
 * through it. When an area is whole in the new look, its line becomes `true`.
 */
export const SHOWN: Readonly<Record<'you' | 'memories' | 'apps' | 'together' | 'privacyRows', boolean>> = {
	you: false,
	memories: false,
	apps: false,
	together: false,
	/** Names, addresses, birthdays, own words, deleting by itself, logs and the policy. */
	privacyRows: false
};
