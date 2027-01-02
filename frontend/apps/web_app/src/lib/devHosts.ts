/** The hosts on which the pages under /dev open: a developer's machine and dev or preview deployments. */
export function isDevHost(hostname: string): boolean {
	return (
		hostname === 'localhost' ||
		hostname === '127.0.0.1' ||
		hostname.includes('.dev.') ||
		hostname.includes('-dev.') ||
		hostname.endsWith('.vercel.app')
	);
}
