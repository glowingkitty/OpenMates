/** Which ways to sign in are set, read as the current app's Security page reads them. Shows only. */
import { apiEndpoints, getApiEndpoint } from '@openmates/ui/src/config/api';

export interface SignInMethods {
	password: boolean;
	twoFactor: boolean;
	recoveryKey: boolean;
}

export async function loadSignInMethods(): Promise<SignInMethods> {
	const response = await fetch(getApiEndpoint(apiEndpoints.auth.methods), { credentials: 'include' });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const answer = await response.json();
	return {
		password: answer.has_password === true,
		twoFactor: answer.has_2fa === true,
		recoveryKey: answer.has_recovery_key === true
	};
}
