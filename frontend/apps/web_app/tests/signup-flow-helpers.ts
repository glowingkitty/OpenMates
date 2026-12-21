/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-require-imports */
export {};
// NOTE:
// These helpers intentionally avoid external dependencies so they can run inside
// the Playwright Docker image without adding repo-wide test packages. We keep
// CommonJS exports to align with the existing Playwright test setup.

const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const { expect } = require('@playwright/test');

/**
 * Default artifacts locations for Playwright screenshot output.
 * We centralize this here so both signup tests keep a consistent output layout.
 */
const ARTIFACTS_DIRNAME = 'artifacts';
const PREVIOUS_RUN_DIRNAME = 'previous_run';
const GMAIL_API_BASE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_RECEIVED_AFTER_TOLERANCE_MS = 10000;
const STEP_SCREENSHOT_TIMEOUT_MS = 10000;
const E2E_LOG_FORWARDING_SESSION_KEY = 'openmates_e2e_log_forwarding';

// ─── Step log — shared state for checkpoint + screenshot interleaving ────────
// Both createSignupLogger and createStepScreenshotter write to this log so the
// MD report generator can reconstruct the full test execution timeline.

interface StepLogEntry {
	index: number;
	timestamp: string;
	type: 'checkpoint' | 'screenshot';
	message: string;
	screenshot?: string;
}

let _stepLogEntries: StepLogEntry[] = [];
let _stepLogPath: string = '';
let _globalStepIndex: number = 0;
let _stepLogInitialized: boolean = false;

function _nextStepIndex(): number {
	_globalStepIndex += 1;
	return _globalStepIndex;
}

function _flushStepLog(): void {
	if (_stepLogPath) {
		try {
			fs.writeFileSync(_stepLogPath, JSON.stringify(_stepLogEntries, null, 2));
		} catch {
			// Best-effort — don't fail the test if log write fails
		}
	}
}

/**
 * Initialize (or reset) the step log for a new test run.
 * Called automatically by createSignupLogger/createStepScreenshotter.
 */
function initStepLog(artifactsDirname: string = ARTIFACTS_DIRNAME): void {
	_stepLogEntries = [];
	_globalStepIndex = 0;
	_stepLogInitialized = true;
	fs.mkdirSync(artifactsDirname, { recursive: true });
	_stepLogPath = path.join(artifactsDirname, 'step-log.json');
}

function _ensureStepLogInit(artifactsDirname: string = ARTIFACTS_DIRNAME): void {
	if (!_stepLogInitialized) {
		initStepLog(artifactsDirname);
	}
}

// ─── Logger and screenshotter ────────────────────────────────────────────────

/**
 * Build a structured step logger for signup tests.
 * The counter is intentionally scoped per test to keep logs readable.
 * Also writes entries to artifacts/step-log.json for MD report generation.
 */
function createSignupLogger(
	prefix: string = 'SIGNUP_FLOW',
	{ artifactsDirname = ARTIFACTS_DIRNAME }: { artifactsDirname?: string } = {}
): (message: string, metadata?: Record<string, unknown>) => void {
	_ensureStepLogInit(artifactsDirname);
	return (message: string, metadata: Record<string, unknown> = {}): void => {
		const timestamp = new Date().toISOString();
		const idx = _nextStepIndex();
		const step = String(idx).padStart(2, '0');
		const metaSuffix = Object.keys(metadata).length ? ` | meta=${JSON.stringify(metadata)}` : '';
		console.log(`[${prefix}][${step}][${timestamp}] ${message}${metaSuffix}`);

		_stepLogEntries.push({ index: idx, timestamp, type: 'checkpoint', message });
		_flushStepLog();
	};
}

/**
 * Move any existing screenshots into artifacts/previous_run at startup.
 * This preserves the last run's images while keeping the current run clean.
 */
async function archiveExistingScreenshots(
	logStep: (message: string, metadata?: Record<string, unknown>) => void,
	{
		artifactsDirname = ARTIFACTS_DIRNAME,
		previousRunDirname = PREVIOUS_RUN_DIRNAME
	}: {
		artifactsDirname?: string;
		previousRunDirname?: string;
	} = {}
): Promise<void> {
	const artifactsDir = path.resolve(process.cwd(), artifactsDirname);
	const previousRunDir = path.join(artifactsDir, previousRunDirname);

	await fs.promises.mkdir(artifactsDir, { recursive: true });

	const existingEntries = await fs.promises.readdir(artifactsDir, { withFileTypes: true });
	const existingScreenshots = existingEntries.filter((entry: any) => {
		return entry.isFile() && entry.name.toLowerCase().endsWith('.png');
	});

	if (existingScreenshots.length === 0) {
		logStep('No prior screenshots found to archive.', { artifactsDir });
		return;
	}

	await fs.promises.mkdir(previousRunDir, { recursive: true });

	const previousRunEntries = await fs.promises.readdir(previousRunDir, { withFileTypes: true });
	for (const entry of previousRunEntries) {
		if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.png')) {
			continue;
		}
		try {
			await fs.promises.unlink(path.join(previousRunDir, entry.name));
		} catch (error: any) {
			if (error?.code !== 'ENOENT') {
				throw error;
			}
			logStep('Screenshot already removed during cleanup.', { filename: entry.name });
		}
	}

	for (const entry of existingScreenshots) {
		const sourcePath = path.join(artifactsDir, entry.name);
		const destinationPath = path.join(previousRunDir, entry.name);
		try {
			await fs.promises.rename(sourcePath, destinationPath);
		} catch (error: any) {
			if (error?.code !== 'ENOENT') {
				throw error;
			}
			logStep('Screenshot already moved during cleanup.', { filename: entry.name });
		}
	}

	logStep('Archived prior screenshots into previous_run.', {
		movedCount: existingScreenshots.length,
		previousRunDir
	});
}

/**
 * Build a screenshot helper that numbers each capture for easier ordering.
 * Using a per-test counter prevents filename collisions between runs.
 */
function createStepScreenshotter(
	logStep: (message: string, metadata?: Record<string, unknown>) => void,
	{
		filenamePrefix = '',
		artifactsDirname = ARTIFACTS_DIRNAME,
		fullPage = true
	}: {
		filenamePrefix?: string;
		artifactsDirname?: string;
		fullPage?: boolean;
	} = {}
): (page: any, label: string, options?: { fullPage?: boolean }) => Promise<void> {
	_ensureStepLogInit(artifactsDirname);
	let screenshotIndex = 1;
	return async (page: any, label: string, options?: { fullPage?: boolean }): Promise<void> => {
		const safeLabel = label
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, '-')
			.replace(/^-|-$/g, '');
		const prefix = filenamePrefix ? `${filenamePrefix}-` : '';
		const filename = `${prefix}${String(screenshotIndex).padStart(2, '0')}-${safeLabel || 'step'}.png`;
		screenshotIndex += 1;
		// Small delay to allow UI transitions to settle before capture.
		await page.waitForTimeout(1000);
		try {
			await page.screenshot({
				path: `${artifactsDirname}/${filename}`,
				fullPage: options?.fullPage ?? fullPage,
				timeout: STEP_SCREENSHOT_TIMEOUT_MS
			});
		} catch (error) {
			logStep('Step screenshot failed (non-fatal).', {
				label,
				filename,
				error: error instanceof Error ? error.message : String(error)
			});
			return;
		}
		logStep('Captured step screenshot.', { label, filename });

		// Write screenshot entry to step log for MD report generation
		const idx = _nextStepIndex();
		_stepLogEntries.push({
			index: idx,
			timestamp: new Date().toISOString(),
			type: 'screenshot',
			message: label,
			screenshot: filename
		});
		_flushStepLog();
	};
}

/**
 * Toggle helper to avoid viewport/visibility flakiness for compact signup forms.
 * We scroll into view first, then explicitly check/uncheck the input.
 */
async function setToggleChecked(toggleLocator: any, shouldBeChecked: boolean): Promise<void> {
	try {
		await toggleLocator.scrollIntoViewIfNeeded();
		if (shouldBeChecked) {
			await toggleLocator.check({ force: true });
		} else {
			await toggleLocator.uncheck({ force: true });
		}
	} catch {
		// Fallback: directly toggle the checkbox state if viewport constraints block clicks.
		// This keeps the test moving while still exercising the underlying change handler.
		await toggleLocator.evaluate((element: HTMLInputElement, desired: boolean) => {
			element.checked = desired;
			element.dispatchEvent(new Event('change', { bubbles: true }));
		}, shouldBeChecked);
	}
}

async function expectVisibleSettingsMenu(page: any, timeout = 15000): Promise<any> {
	const settingsMenu = page.locator('[data-testid="settings-menu"].visible');
	await expect(settingsMenu).toBeVisible({ timeout: Math.min(timeout, 10000) });
	await expect(
		settingsMenu.locator('[data-testid="menu-item"][role="menuitem"]').first()
	).toBeVisible({ timeout });
	return settingsMenu;
}

async function validateSignupInviteIfRequired(
	page: any,
	logStep: (message: string, metadata?: Record<string, unknown>) => void = () => undefined
): Promise<void> {
	const inviteCodeInput = page.getByTestId('signup-invite-code-input');
	if (!(await inviteCodeInput.isVisible().catch(() => false))) return;

	const inviteCode = process.env.E2E_SIGNUP_INVITE_CODE;
	if (!inviteCode) {
		throw new Error('E2E_SIGNUP_INVITE_CODE is required when dev signup requires an invite code.');
	}

	// Keep the invite code out of automatic failure screenshots and videos.
	await inviteCodeInput.evaluate((input: HTMLInputElement) => {
		input.type = 'password';
	});
	await inviteCodeInput.fill(inviteCode);
	await page.locator('input[autocomplete="username"]').waitFor({ state: 'visible', timeout: 10000 });
	logStep('Validated the configured invite code.');
}

/**
 * Fill Stripe Payment Element card fields with a fallback for iframe layouts.
 * The element can render either a unified payment iframe or separate card frames.
 */
async function fillStripeCardDetails(page: any, cardNumber: string): Promise<void> {
	// Stripe Payment Element uses a single iframe titled "Secure payment input frame".
	// Input field names vary: Stripe uses "number"/"expiry"/"cvc" in the Payment Element
	// and "cardNumber"/"cardExpiry"/"cardCvc" in the older Elements API.
	// We use pressSequentially (not fill) to fire keyboard events that Stripe's JS needs
	// to properly validate the card and enable the submit button.
	const paymentFrame = page.frameLocator('iframe[title="Secure payment input frame"]');
	try {
		const cardInput = paymentFrame
			.locator('input[name="number"], input[name="cardNumber"], input[autocomplete="cc-number"]')
			.first();
		await cardInput.waitFor({ state: 'visible', timeout: 30000 });
		await cardInput.click();
		await cardInput.pressSequentially(cardNumber, { delay: 30 });

		const expiryInput = paymentFrame.locator(
			'input[name="expiry"], input[name="cardExpiry"], input[autocomplete="cc-exp"]'
		);
		await expiryInput.click();
		await expiryInput.pressSequentially('1234', { delay: 30 });

		const cvcInput = paymentFrame.locator(
			'input[name="cvc"], input[name="cardCvc"], input[autocomplete="cc-csc"]'
		);
		await cvcInput.click();
		await cvcInput.pressSequentially('123', { delay: 30 });

		// Stripe Payment Element shows a postal/ZIP field when the detected country
		// (browser locale → US in our Docker test container) requires it. Without
		// filling it the "Buy for X EUR" submit button stays disabled. Try the
		// common name/autocomplete combinations and silently skip when not present
		// (e.g. EU geo where Stripe omits the field).
		const postalInput = paymentFrame
			.locator(
				'input[name="postalCode"], input[name="postal_code"], input[autocomplete="postal-code"]'
			)
			.first();
		if (await postalInput.isVisible({ timeout: 2000 }).catch(() => false)) {
			await postalInput.click();
			await postalInput.pressSequentially('12345', { delay: 30 });
		}
		await page.keyboard.press('Tab');
		return;
	} catch {
		// Fallback to the split Stripe iframe layout (card number/expiry/CVC separate).
	}

	const cardNumberFrame = page.frameLocator('iframe[title*="card number"]');
	const expFrame = page.frameLocator('iframe[title*="expiration"]');
	const cvcFrame = page.frameLocator('iframe[title*="security code"], iframe[title*="CVC"]');

	const splitCardInput = cardNumberFrame.locator(
		'input[name="cardNumber"], input[autocomplete="cc-number"]'
	);
	await splitCardInput.click();
	await splitCardInput.pressSequentially(cardNumber, { delay: 30 });

	const splitExpInput = expFrame.locator('input[name="cardExpiry"], input[autocomplete="cc-exp"]');
	await splitExpInput.click();
	await splitExpInput.pressSequentially('1234', { delay: 30 });

	const splitCvcInput = cvcFrame.locator('input[name="cardCvc"], input[autocomplete="cc-csc"]');
	await splitCvcInput.click();
	await splitCvcInput.pressSequentially('123', { delay: 30 });
	await page.keyboard.press('Tab');
}

/**
 * Pick the first allowed test domain from the comma-separated env var.
 * We keep this deterministic so the backend allowlist logic stays predictable.
 */
function getSignupTestDomain(signupTestEmailDomains?: string): string | null {
	if (!signupTestEmailDomains) {
		return null;
	}

	const domains = signupTestEmailDomains
		.split(',')
		.map((domain) => domain.trim())
		.filter(Boolean);

	return domains.length > 0 ? domains[0] : null;
}

/**
 * Build a time-based signup email address.
 *
 * The Gmail +alias format routes all test emails to one inbox while keeping
 * each signup address unique for the backend domain allowlist.
 */
function buildSignupEmail(domain: string): string {
	const now = new Date();
	const monthNames = [
		'jan',
		'feb',
		'mar',
		'apr',
		'may',
		'jun',
		'jul',
		'aug',
		'sep',
		'oct',
		'nov',
		'dec'
	];

	const month = monthNames[now.getMonth()];
	const day = String(now.getDate()).padStart(2, '0');
	const hour = String(now.getHours()).padStart(2, '0');
	const minute = String(now.getMinutes()).padStart(2, '0');
	const second = String(now.getSeconds()).padStart(2, '0');
	// Add seconds + 3-char random suffix so concurrent signup specs (dispatched in
	// the same batch) never generate the same email address.  Without this, all
	// signup tests in a daily run share one email and their verification codes
	// collide in the cache — only the last to verify succeeds.
	const rand = Math.random().toString(36).slice(2, 5);
	const timePart = `${month}${day}${hour}${minute}${second}${rand}`;

	// Gmail +alias mode: openmates-e2e+jan15133342abc@gmail.com
	const gmailTestAddress = process.env.OPENMATES_CI_MAILPIT_URL
		? process.env.OPENMATES_CI_MAIL_TEST_ADDRESS
		: process.env.GMAIL_TEST_ADDRESS;
	if (gmailTestAddress && gmailTestAddress.includes('@')) {
		const [localPart, gmailDomain] = gmailTestAddress.split('@');
		return `${localPart}+${timePart}@${gmailDomain}`;
	}

	throw new Error(`A signup test inbox address is required; legacy domain ${domain} is unsupported.`);
}

function deriveSignupCleanupApiUrl(): string {
	const explicitApiUrl = process.env.OPENMATES_E2E_API_URL || process.env.PLAYWRIGHT_TEST_API_URL;
	if (explicitApiUrl) return explicitApiUrl.replace(/\/$/, '');

	const baseUrl = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
	return baseUrl
		.replace('://app.', '://api.')
		.replace('://www.', '://api.')
		.replace('://openmates.org', '://api.openmates.org')
		.replace(/\/$/, '');
}

function sha256Base64(value: string): string {
	return nodeCrypto.createHash('sha256').update(value).digest('base64');
}

async function cleanupFailedSignupAccount(
	signupEmail: string | null | undefined,
	logStep: (message: string, metadata?: Record<string, unknown>) => void = () => undefined,
	{ testFile = 'unknown signup spec' }: { testFile?: string } = {}
): Promise<boolean> {
	if (!signupEmail) {
		logStep('Skipped failed signup cleanup because no signup email was generated.');
		return false;
	}

	const adminApiKey = process.env.OPENMATES_TEST_ACCOUNT_API_KEY;
	if (!adminApiKey) {
		logStep('Skipped failed signup cleanup because OPENMATES_TEST_ACCOUNT_API_KEY is unavailable.');
		return false;
	}

	const apiUrl = deriveSignupCleanupApiUrl();
	const hashedEmail = sha256Base64(signupEmail.trim().toLowerCase());
	try {
		const response = await fetch(`${apiUrl}/v1/auth/cleanup_failed_signup`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${adminApiKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				hashed_email: hashedEmail,
				test_file: testFile,
				reason: 'Playwright signup spec failed before normal account deletion'
			})
		});

		const bodyText = await response.text();
		let body: any = null;
		try {
			body = bodyText ? JSON.parse(bodyText) : null;
		} catch {
			body = null;
		}

		if (!response.ok) {
			logStep('Failed signup cleanup request was rejected.', {
				status: response.status,
				hashedEmailPrefix: hashedEmail.slice(0, 12)
			});
			return false;
		}

		logStep('Queued failed signup account cleanup.', {
			hashedEmailPrefix: hashedEmail.slice(0, 12),
			queued: Boolean(body?.queued),
			deleted: Boolean(body?.deleted)
		});
		return true;
	} catch (error) {
		logStep('Failed signup cleanup request errored.', {
			error: error instanceof Error ? error.message : String(error),
			hashedEmailPrefix: hashedEmail.slice(0, 12)
		});
		return false;
	}
}

/**
 * Extract all clickable links from a message payload.
 */
function extractMessageLinks(message: { html?: { body?: string }; text?: { body?: string } }): string[] {
	const htmlBody = message.html?.body || '';
	const textBody = message.text?.body || '';
	const links: string[] = [];

	const hrefRegex = /href=["']([^"']+)["']/gi;
	let hrefMatch = hrefRegex.exec(htmlBody);
	while (hrefMatch) {
		links.push(hrefMatch[1]);
		hrefMatch = hrefRegex.exec(htmlBody);
	}

	const urlRegex = /https?:\/\/[^\s"'<>]+/gi;
	const textMatches = textBody.match(urlRegex) || [];
	const htmlMatches = htmlBody.match(urlRegex) || [];
	links.push(...textMatches, ...htmlMatches);

	return Array.from(new Set(links));
}

/**
 * Extract a refund link from a purchase confirmation email.
 */
function extractRefundLink(message: { html?: { body?: string }; text?: { body?: string } }): string | null {
	const links = extractMessageLinks(message);
	const htmlBody = message.html?.body || '';
	const textBody = message.text?.body || '';
	const refundKeyword = /refund/i;

	const refundLink = links.find((link) => refundKeyword.test(link));
	if (refundLink) return refundLink;

	for (const link of links) {
		const linkIndex = textBody.indexOf(link);
		if (linkIndex === -1) continue;
		const contextStart = Math.max(0, linkIndex - 120);
		const contextEnd = Math.min(textBody.length, linkIndex + link.length + 120);
		const contextSlice = textBody.slice(contextStart, contextEnd);
		if (refundKeyword.test(contextSlice)) return link;
	}

	const anchorRegex = /<a [^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gis;
	let anchorMatch = anchorRegex.exec(htmlBody);
	while (anchorMatch) {
		const anchorText = anchorMatch[2].replace(/<[^>]*>/g, ' ');
		const anchorIndex = anchorMatch.index;
		const htmlContext = htmlBody.slice(
			Math.max(0, anchorIndex - 120),
			Math.min(htmlBody.length, anchorIndex + anchorMatch[0].length + 120)
		);
		if (refundKeyword.test(anchorText) || refundKeyword.test(htmlContext)) {
			return anchorMatch[1];
		}
		anchorMatch = anchorRegex.exec(htmlBody);
	}

	const invoiceLink = links.find(
		(link) =>
			/#settings\/billing\/invoices\//i.test(link) ||
			/\/settings\/billing\/invoices\//i.test(link)
	);
	return invoiceLink || null;
}

/**
 * Gmail API email client for automated email assertions.
 * Uses OAuth2 refresh tokens to authenticate against the Gmail REST API.
 * No npm dependencies — pure fetch() calls.
 *
 * Gmail uses +alias addressing: emails sent to "account+anything@gmail.com"
 * arrive in the same inbox. We use the `to:` query to filter by recipient.
 */
function createGmailClient({
	clientId,
	clientSecret,
	refreshToken
}: {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
}) {
	if (!clientId || !clientSecret || !refreshToken) {
		throw new Error(
			'Gmail client requires GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN.'
		);
	}

	let cachedAccessToken: string | null = null;
	let tokenExpiresAt = 0;

	/**
	 * Get a valid access token, refreshing if expired or missing.
	 */
	async function getAccessToken(): Promise<string> {
		if (cachedAccessToken && Date.now() < tokenExpiresAt) {
			return cachedAccessToken;
		}

		const response = await fetch(GMAIL_TOKEN_URL, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				refresh_token: refreshToken,
				grant_type: 'refresh_token'
			})
		});

		if (!response.ok) {
			const errorBody = await response.text();
			throw new Error(`Gmail token refresh failed (${response.status}): ${errorBody}`);
		}

		const data = await response.json();
		cachedAccessToken = data.access_token;
		// Expire 60s early to avoid edge cases
		tokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000;
		return cachedAccessToken!;
	}

	/**
	 * Call the Gmail REST API with automatic auth.
	 */
	async function gmailFetch(
		path: string,
		options: { method?: string; headers?: Record<string, string> } = {}
	): Promise<any> {
		const token = await getAccessToken();
		const response = await fetch(`${GMAIL_API_BASE_URL}${path}`, {
			method: options.method || 'GET',
			headers: {
				Authorization: `Bearer ${token}`,
				...options.headers
			}
		});

		if (!response.ok) {
			const errorBody = await response.text();
			throw new Error(`Gmail API error (${response.status}): ${errorBody}`);
		}

		return response.json();
	}

	/**
	 * Gmail message shape (minimal fields used in tests).
	 * Normalized for the email assertions shared by signup and notification tests.
	 */
	interface GmailMessage {
		id?: string;
		_id?: string;
		subject?: string;
		received?: string;
		recipients?: string[];
		text?: { body?: string };
		html?: { body?: string };
		attachments?: Array<{
			filename: string;
			mimeType: string;
			attachmentId?: string;
			data?: string;
		}>;
	}

	/**
	 * Parse a Gmail API message payload into our normalized shape.
	 * Gmail returns messages in a nested parts structure with base64url-encoded bodies.
	 */
	function parseGmailMessage(raw: any): GmailMessage {
		const headers: any[] = raw.payload?.headers || [];
		const getHeader = (name: string): string =>
			headers.find((h: any) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
		const subject = getHeader('subject');
		const received = raw.internalDate
			? new Date(Number(raw.internalDate)).toISOString()
			: getHeader('date');
		const recipients = ['to', 'delivered-to', 'x-original-to', 'envelope-to', 'x-forwarded-to']
			.map(getHeader)
			.filter(Boolean);

		let textBody = '';
		let htmlBody = '';
		const attachments: GmailMessage['attachments'] = [];

		function extractParts(part: any): void {
			if (!part) return;
			const mimeType = part.mimeType || '';
			const bodyData = part.body?.data;
			const filename = part.filename || '';

			if (filename) {
				attachments.push({
					filename,
					mimeType,
					attachmentId: part.body?.attachmentId,
					data: bodyData
				});
			}

			if (bodyData && !filename) {
				const decoded = Buffer.from(bodyData, 'base64url').toString('utf-8');
				if (mimeType === 'text/plain') textBody = decoded;
				if (mimeType === 'text/html') htmlBody = decoded;
			}

			if (part.parts) {
				for (const subPart of part.parts) {
					extractParts(subPart);
				}
			}
		}

		extractParts(raw.payload);

		return {
			id: raw.id,
			subject,
			received,
			recipients,
			text: { body: textBody },
			html: { body: htmlBody },
			attachments
		};
	}

	/**
	 * No-op for Gmail — we use gmail.readonly scope so can't delete.
	 * Stale messages are filtered out by received time in waitForMessage,
	 * so inbox cleanup is not needed.
	 */
	async function deleteAllMessages(): Promise<void> {
		console.log('[Gmail] deleteAllMessages is a no-op (using after: filter instead).');
	}

	/**
	 * Poll Gmail for a message matching a recipient and optional subject.
	 * Gmail search does not reliably match plus aliases across provider-specific
	 * delivery headers, so list recent messages and filter full headers locally.
	 *
	 * The recipient must be the configured Gmail inbox or one of its aliases.
	 */
	async function waitForMessage({
		sentTo,
		subjectContains,
		receivedAfter,
		timeoutMs = 120000,
		pollIntervalMs = 5000
	}: {
		sentTo: string;
		subjectContains?: string;
		receivedAfter: string;
		timeoutMs?: number;
		pollIntervalMs?: number;
	}): Promise<GmailMessage> {
		const configuredAddress = process.env.GMAIL_TEST_ADDRESS?.toLowerCase();
		if (!configuredAddress) {
			throw new Error('GMAIL_TEST_ADDRESS is required for Gmail message polling.');
		}
		const [configuredLocal, configuredDomain] = configuredAddress.split('@');
		const [recipientLocal, recipientDomain] = sentTo.toLowerCase().split('@');
		if (
			!configuredLocal ||
			!configuredDomain ||
			recipientDomain !== configuredDomain ||
			(recipientLocal !== configuredLocal && !recipientLocal.startsWith(`${configuredLocal}+`))
		) {
			throw new Error('Gmail recipient must match GMAIL_TEST_ADDRESS or one of its run aliases.');
		}
		const deadline = Date.now() + timeoutMs;
		const receivedAfterMs = new Date(receivedAfter).getTime() - GMAIL_RECEIVED_AFTER_TOLERANCE_MS;
		const normalizedSentTo = sentTo.toLowerCase();

		while (Date.now() < deadline) {
			const elapsed = Math.round((Date.now() - (deadline - timeoutMs)) / 1000);
			try {
				const query = subjectContains ? `subject:${subjectContains}` : '';
				const encodedQuery = encodeURIComponent(query);
				const queryParam = encodedQuery ? `q=${encodedQuery}&` : '';
				const listData = await gmailFetch(`/messages?${queryParam}maxResults=20`);
				const messages: any[] = listData.messages || [];

				console.log(`[Gmail] ${elapsed}s: listed ${messages.length} recent message(s)`);

				for (const message of messages) {
					const fullMessage = await gmailFetch(`/messages/${message.id}?format=full`);
					const parsed = parseGmailMessage(fullMessage);
					const receivedMs = parsed.received ? new Date(parsed.received).getTime() : 0;
					const recipientMatch = (parsed.recipients || []).some((recipient) =>
						recipient.toLowerCase().includes(normalizedSentTo)
					);

					if (!recipientMatch) {
						console.log(`[Gmail] Skipping — recipient mismatch: ${JSON.stringify(parsed.recipients)}`);
						continue;
					}

					if (receivedAfterMs && receivedMs < receivedAfterMs) {
						console.log(`[Gmail] Skipping — too old: ${parsed.received} < ${receivedAfter}`);
						continue;
					}

					if (
						subjectContains &&
						!(parsed.subject || '').toLowerCase().includes(subjectContains.toLowerCase())
					) {
						console.log(`[Gmail] Skipping — subject mismatch: "${parsed.subject}"`);
						continue;
					}

					console.log(`[Gmail] Found matching message: "${parsed.subject}"`);
					return parsed;
				}
			} catch (err: any) {
				console.log(`[Gmail] ${elapsed}s: poll error: ${err.message}`);
			}

			await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
		}

		throw new Error(`Timed out waiting for Gmail message sent to ${sentTo}`);
	}

	/**
	 * Extract the first 6-digit code from a message body or subject.
	 */
	function extractSixDigitCode(message: GmailMessage): string | null {
		const candidateText = [
			message.subject || '',
			message.text?.body || '',
			message.html?.body || ''
		].join(' ');

		const match = candidateText.match(/\b(\d{6})\b/);
		return match ? match[1] : null;
	}

	async function getPdfAttachments(
		message: GmailMessage
	): Promise<Array<{ filename: string; content: Buffer }>> {
		if (!message.id) return [];

		const pdfAttachments = (message.attachments || []).filter(
			(attachment) =>
				/\.pdf$/i.test(attachment.filename) || attachment.mimeType === 'application/pdf'
		);

		const results: Array<{ filename: string; content: Buffer }> = [];
		for (const attachment of pdfAttachments) {
			let data = attachment.data;
			if (!data && attachment.attachmentId) {
				const attachmentData = await gmailFetch(
					`/messages/${message.id}/attachments/${attachment.attachmentId}`
				);
				data = attachmentData.data;
			}
			if (data) {
				results.push({
					filename: attachment.filename,
					content: Buffer.from(data, 'base64url')
				});
			}
		}

		return results;
	}

	return {
		gmailFetch,
		deleteAllMessages,
		waitForMessage,
		extractSixDigitCode,
		extractMessageLinks,
		extractRefundLink,
		getPdfAttachments
	};
}

/** Create the only supported automated-test inbox client. */
function createEmailClient(recipientEmail?: string): {
	provider: 'gmail';
	deleteAllMessages: () => Promise<void>;
	waitForMessage: (opts: {
		sentTo: string;
		subjectContains?: string;
		receivedAfter: string;
		timeoutMs?: number;
		pollIntervalMs?: number;
	}) => Promise<any>;
	extractSixDigitCode: (message: any) => string | null;
	extractMessageLinks: (message: any) => string[];
	extractRefundLink: (message: any) => string | null;
	getPdfAttachments: (message: any) => Promise<Array<{ filename: string; content: Buffer }>>;
} | null {
	const gmailClientId = process.env.GMAIL_CLIENT_ID;
	const gmailClientSecret = process.env.GMAIL_CLIENT_SECRET;
	const gmailRefreshToken = process.env.GMAIL_REFRESH_TOKEN;

	if (gmailClientId && gmailClientSecret && gmailRefreshToken) {
		const client = createGmailClient({
			clientId: gmailClientId,
			clientSecret: gmailClientSecret,
			refreshToken: gmailRefreshToken
		});
		if (recipientEmail) {
			const configuredAddress = process.env.GMAIL_TEST_ADDRESS?.toLowerCase();
			const [configuredLocal, configuredDomain] = configuredAddress?.split('@') ?? [];
			const [recipientLocal, recipientDomain] = recipientEmail.toLowerCase().split('@');
			if (
				!configuredLocal ||
				!configuredDomain ||
				recipientDomain !== configuredDomain ||
				(recipientLocal !== configuredLocal && !recipientLocal.startsWith(`${configuredLocal}+`))
			) {
				throw new Error('Email test recipient must match GMAIL_TEST_ADDRESS or one of its aliases.');
			}
		}
		return { provider: 'gmail', ...client };
	}

	return null;
}

/** Gmail API quota is not modeled as a per-test inbox limit. */
async function checkEmailQuota(): Promise<{ available: boolean; current: number; limit: number }> {
	if (
		process.env.GMAIL_CLIENT_ID &&
		process.env.GMAIL_CLIENT_SECRET &&
		process.env.GMAIL_REFRESH_TOKEN &&
		process.env.GMAIL_TEST_ADDRESS
	) {
		console.log('[Gmail] No quota limits — skipping quota check.');
		return { available: true, current: 0, limit: 999999 };
	}
	return { available: false, current: 0, limit: 0 };
}

/** Use the runner-local captured inbox for isolated signup; keep Gmail for live delivery tests. */
function createSignupEmailClient(): ReturnType<typeof createEmailClient> | {
	provider: 'mailpit';
	deleteAllMessages: () => Promise<void>;
	extractMessageLinks: (message: any) => string[];
	extractRefundLink: (message: any) => string | null;
	getPdfAttachments: (message: any) => Promise<Array<{ filename: string; content: Buffer }>>;
	waitForMessage: (opts: {
		sentTo: string;
		subjectContains?: string;
		receivedAfter: string;
		timeoutMs?: number;
		pollIntervalMs?: number;
	}) => Promise<any>;
	extractSixDigitCode: (message: any) => string | null;
} {
	const mailpitUrl = process.env.OPENMATES_CI_MAILPIT_URL;
	if (!mailpitUrl) return createEmailClient();
	if (process.env.CI !== 'true' || mailpitUrl !== 'http://127.0.0.1:8025' ||
		process.env.OPENMATES_CI_MAIL_TEST_ADDRESS !== 'ci-inbox@example.com') {
		throw new Error('Signup mail capture requires the isolated CI inbox.');
	}
	return {
		provider: 'mailpit',
		async waitForMessage({ sentTo, subjectContains, receivedAfter, timeoutMs = 120000, pollIntervalMs = 1000 }) {
			const address = sentTo.toLowerCase();
			if (
				!/^ci-inbox\+[a-z0-9]+@example\.com$/.test(address) &&
				!/^ci-[a-f0-9]{32}@example\.com$/.test(address)
			) {
				throw new Error('Signup recipient must be a run-scoped CI inbox alias or fixture account.');
			}
			const after = new Date(receivedAfter).getTime() - GMAIL_RECEIVED_AFTER_TOLERANCE_MS;
			const deadline = Date.now() + timeoutMs;
			while (Date.now() < deadline) {
				const response = await fetch(`${mailpitUrl}/api/v1/messages?limit=100`, { signal: AbortSignal.timeout(10000) });
				if (!response.ok) throw new Error(`Mailpit list failed (${response.status}).`);
				const listing = await response.json();
				for (const item of listing.messages || []) {
					if (!item.To?.some((to: { Address: string }) => to.Address?.toLowerCase() === address)) continue;
					if (new Date(item.Created).getTime() < after) continue;
					if (subjectContains && !item.Subject?.toLowerCase().includes(subjectContains.toLowerCase())) continue;
					const fullResponse = await fetch(`${mailpitUrl}/api/v1/message/${encodeURIComponent(item.ID)}`, { signal: AbortSignal.timeout(10000) });
					if (!fullResponse.ok) throw new Error(`Mailpit message read failed (${fullResponse.status}).`);
					const full = await fullResponse.json();
					return {
					subject: full.Subject,
					received: full.Created,
					recipients: full.To?.map((to: { Address: string }) => to.Address) || [],
					id: full.ID,
					attachmentParts: (full.Attachments || []).map((part: { PartID: string; FileName: string; ContentType: string }) => ({ partId: part.PartID, filename: part.FileName, contentType: part.ContentType })),
					text: { body: full.Text || '' },
					html: { body: full.HTML || '' }
				};
				}
				await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
			}
			throw new Error('Timed out waiting for signup email in the CI inbox.');
		},
		extractSixDigitCode(message: any): string | null {
			const content = [message.subject, message.text?.body, message.html?.body].join(' ');
			return content.match(/\b\d{6}\b/)?.[0] || null;
		},
		async deleteAllMessages(): Promise<void> {
			const response = await fetch(`${mailpitUrl}/api/v1/messages`, { method: 'DELETE', signal: AbortSignal.timeout(10000) });
			if (!response.ok) throw new Error(`Mailpit delete failed (${response.status}).`);
		},
		extractMessageLinks,
		extractRefundLink,
		async getPdfAttachments(message: any): Promise<Array<{ filename: string; content: Buffer }>> {
			const attachments: Array<{ filename: string; content: Buffer }> = [];
			for (const part of message.attachmentParts || []) {
				if (!/\.pdf$/i.test(part.filename || '') && part.contentType !== 'application/pdf') continue;
				const response = await fetch(`${mailpitUrl}/api/v1/message/${encodeURIComponent(message.id)}/part/${encodeURIComponent(part.partId)}`, { signal: AbortSignal.timeout(20000) });
				if (!response.ok) throw new Error(`Mailpit attachment read failed (${response.status}).`);
				attachments.push({ filename: part.filename, content: Buffer.from(await response.arrayBuffer()) });
			}
			return attachments;
		}
	};
}

async function checkSignupEmailQuota(): Promise<{ available: boolean; current: number; limit: number }> {
	if (process.env.OPENMATES_CI_MAILPIT_URL) return { available: true, current: 0, limit: 999999 };
	return checkEmailQuota();
}

const CLOUD_DEV_ORIGIN = 'https://app.dev.openmates.org';

/** Exercise the cloud email-confirmation UI on the isolated localhost stack. */
async function configureCloudSignupUiForCi(page: any): Promise<void> {
	if (!process.env.OPENMATES_CI_MAILPIT_URL) return;
	if (process.env.CI !== 'true' || process.env.OPENMATES_CI_MAILPIT_URL !== 'http://127.0.0.1:8025') {
		throw new Error('Cloud signup UI simulation requires the isolated CI inbox.');
	}
	await page.route('**/v1/settings/server-status', async (route: any) => {
		const response = await route.fetch();
		if (!response.ok()) throw new Error(`Server status failed (${response.status()}).`);
		const status = await response.json();
		await route.fulfill({
			response,
			json: { ...status, is_self_hosted: false, is_development: true, server_edition: 'development' }
		});
	});
	// The API picks its edition from the request Origin. The isolated stack is
	// served from localhost, so billing, auth and settings calls present the
	// official development origin (the sandbox allows it) and the browser sees
	// its own origin echoed back for CORS.
	// Only the private-cloud sandbox allows that origin; other stacks keep the page origin.
	if (process.env.OPENMATES_CI_OFFICIAL_CLOUD !== '1') return;
	await page.route(/\/v1\/(payments|settings|auth)\//, async (route: any) => {
		const request = route.request();
		const headers: Record<string, string> = { ...request.headers() };
		const pageOrigin = headers.origin;
		if (!pageOrigin) {
			await route.continue();
			return;
		}
		headers.origin = CLOUD_DEV_ORIGIN;
		// The test can end (context closed) while a request is still in flight;
		// that is the end of the journey, not a failure of the shim.
		const response = await route.fetch({ headers }).catch((error: Error) => {
			if (/has been closed/i.test(error.message)) return null;
			throw error;
		});
		if (!response) return;
		const responseHeaders: Record<string, string> = { ...response.headers() };
		if (responseHeaders['access-control-allow-origin']) {
			responseHeaders['access-control-allow-origin'] = pageOrigin;
		}
		// The API scopes session cookies to the official parent domain, which the
		// browser rejects on localhost; keep them host-only here.
		if (responseHeaders['set-cookie']) {
			responseHeaders['set-cookie'] = responseHeaders['set-cookie'].replace(
				/;\s*domain=[^;\n]*/gi,
				''
			);
		}
		await route.fulfill({ response, headers: responseHeaders }).catch((error: Error) => {
			if (!/has been closed/i.test(error.message)) throw error;
		});
	});
}

/**
 * Decode a base32-encoded secret (RFC 4648) into a raw byte buffer.
 * This is required for TOTP generation without external libraries.
 */
function decodeBase32(input: string): Buffer {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
	let bits = '';

	for (const char of cleaned) {
		const value = alphabet.indexOf(char);
		if (value === -1) {
			continue;
		}
		bits += value.toString(2).padStart(5, '0');
	}

	const bytes = [];
	for (let i = 0; i + 8 <= bits.length; i += 8) {
		bytes.push(parseInt(bits.slice(i, i + 8), 2));
	}

	return Buffer.from(bytes);
}

/**
 * Generate a 6-digit TOTP using HMAC-SHA1 and a 30-second step.
 * This matches common authenticator behavior without extra dependencies.
 */
function generateTotp(secret: string, windowOffset: number = 0): string {
	const key = decodeBase32(secret);
	const timeStep = 30;
	const counter = Math.floor(Date.now() / 1000 / timeStep) + windowOffset;
	const counterBuffer = Buffer.alloc(8);
	counterBuffer.writeBigUInt64BE(BigInt(counter));

	const hmac = nodeCrypto.createHmac('sha1', key).update(counterBuffer).digest();
	const offset = hmac[hmac.length - 1] & 0x0f;
	const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000;

	return String(code).padStart(6, '0');
}

/**
 * Assert that no missing translation placeholders are visible on the page.
 *
 * Detects two failure modes:
 *   1. `[T:key.name]` — the i18n system's explicit placeholder when a key is missing.
 *   2. `[object Object]` — rendered when a translation key accidentally points to an
 *      intermediate YAML node (object) instead of a leaf string, or when any non-string
 *      value leaks into the DOM.
 *
 * Throws a descriptive error listing every unique occurrence found.
 *
 * Usage: call after the page has fully loaded and rendered its UI.
 *
 * @param page - Playwright page object
 */
async function assertNoMissingTranslations(page: any): Promise<void> {
	const body = await page.locator('body').innerText();
	const errors: string[] = [];

	// Check for missing translation placeholders: [T:some.key]
	const missingKeys = body.match(/\[T:[^\]]+\]/g);
	if (missingKeys) {
		const unique = [...new Set(missingKeys)];
		errors.push(`Missing translation keys:\n  ${unique.join('\n  ')}`);
	}

	// Check for [object Object] — indicates a non-string value leaked into the DOM,
	// typically from a translation key pointing to an object node instead of a string.
	const objectMatches = body.match(/\[object Object\]/g);
	if (objectMatches) {
		errors.push(
			`Found ${objectMatches.length} occurrence(s) of "[object Object]" in the DOM — likely a broken translation or non-string value rendered as text.`
		);
	}

	if (errors.length > 0) {
		throw new Error(`Translation issues detected:\n${errors.join('\n')}`);
	}
}

/**
 * Retrieve test account credentials for a given worker slot.
 *
 * The runner passes PLAYWRIGHT_WORKER_SLOT to each container so that
 * parallel Playwright workers use separate accounts and avoid test collisions.
 *
 * Env var naming convention:
 *   Slot 1: OPENMATES_TEST_ACCOUNT_1_EMAIL  (or fallback: OPENMATES_TEST_ACCOUNT_EMAIL)
 *   Slot 2: OPENMATES_TEST_ACCOUNT_2_EMAIL
 *   ...
 *   Slot 27: OPENMATES_TEST_ACCOUNT_27_EMAIL
 *
 * When the numbered slot vars are not set (e.g. running a single test manually),
 * we fall back to the base OPENMATES_TEST_ACCOUNT_* vars for backward compatibility.
 */
function getTestAccount(slot?: number): {
	email: string | undefined;
	password: string | undefined;
	otpKey: string | undefined;
} {
	const s = slot ?? parseInt(process.env.PLAYWRIGHT_WORKER_SLOT || '1', 10);
	return {
		email:
			process.env[`OPENMATES_TEST_ACCOUNT_${s}_EMAIL`] || process.env.OPENMATES_TEST_ACCOUNT_EMAIL,
		password:
			process.env[`OPENMATES_TEST_ACCOUNT_${s}_PASSWORD`] ||
			process.env.OPENMATES_TEST_ACCOUNT_PASSWORD,
		otpKey:
			process.env[`OPENMATES_TEST_ACCOUNT_${s}_OTP_KEY`] ||
			process.env.OPENMATES_TEST_ACCOUNT_OTP_KEY
	};
}

const ISOLATED_TEST_ACCOUNT_SLOTS: Record<string, number> = {
	'account-recovery-flow.spec.ts': 14,
	'backup-code-login-flow.spec.ts': 15,
	'backup-codes-settings.spec.ts': 16,
	'cli-created-account-login.spec.ts': 17,
	'recovery-key-login-flow.spec.ts': 17,
	'recovery-key-settings.spec.ts': 18,
	'settings-change-email.spec.ts': 19,
	'api-keys-flow.spec.ts': 20,
	'device-approval-sensitive-flow.spec.ts': 20,
	'landing-auth-links.spec.ts': 21
};

function _getNumberedTestAccount(slot: number): {
	email: string | undefined;
	password: string | undefined;
	otpKey: string | undefined;
} {
	return {
		email: process.env[`OPENMATES_TEST_ACCOUNT_${slot}_EMAIL`],
		password: process.env[`OPENMATES_TEST_ACCOUNT_${slot}_PASSWORD`],
		otpKey: process.env[`OPENMATES_TEST_ACCOUNT_${slot}_OTP_KEY`]
	};
}

/**
 * Retrieve credentials for specs that mutate persistent auth state.
 *
 * GitHub Actions maps the selected source account into slot 1 credentials, so
 * OPENMATES_TEST_ACCOUNT_SOURCE_SLOT is the authoritative original account slot.
 * Local Docker runs can still use PLAYWRIGHT_WORKER_SLOT directly.
 */
function getIsolatedTestAccount(specName: string): {
	email: string | undefined;
	password: string | undefined;
	otpKey: string | undefined;
} {
	const expectedSlot = ISOLATED_TEST_ACCOUNT_SLOTS[specName];
	if (!expectedSlot) {
		throw new Error(`No isolated test account policy configured for ${specName}.`);
	}

	const sourceSlotRaw = process.env.OPENMATES_TEST_ACCOUNT_SOURCE_SLOT;
	const workerSlotRaw = process.env.PLAYWRIGHT_WORKER_SLOT || '1';
	const actualSourceSlot = parseInt(sourceSlotRaw || workerSlotRaw, 10);
	if (actualSourceSlot !== expectedSlot) {
		throw new Error(
			`${specName} must run on isolated test account slot ${expectedSlot}; received slot ${actualSourceSlot}. ` +
				'Use scripts/run_tests.py so the reserved account policy is applied.'
		);
	}

	const credentialSlot = sourceSlotRaw ? parseInt(workerSlotRaw, 10) : expectedSlot;
	const account = _getNumberedTestAccount(credentialSlot);
	if (!account.email || !account.password || !account.otpKey) {
		console.warn(
			`${specName} is missing isolated credentials for source slot ${expectedSlot} ` +
				`(credential slot ${credentialSlot}). The spec will be skipped; base OPENMATES_TEST_ACCOUNT_* fallback is disabled for this spec.`
		);
	}
	return account;
}

/**
 * Build the hash fragment params for E2E debug log forwarding.
 *
 * When E2E_DEBUG_TOKEN and E2E_RUN_ID are set (injected by run-tests-worker.sh),
 * returns a hash fragment that activates client-side log forwarding to OpenObserve.
 * This works pre-login so the full test flow — including the login page itself — is
 * captured and queryable via `debug.py logs --debug-id {runId}`.
 *
 * Usage in specs:
 *   await page.goto(getE2EDebugUrl('/'));
 *   await page.goto(getE2EDebugUrl('/#gift-card=CODE'));   // composable with other hashes
 *
 * When env vars are missing (local manual runs), returns the base URL unchanged.
 */
function getE2EDebugUrl(path: string = '/'): string {
	const token = process.env.E2E_DEBUG_TOKEN;
	const runId = process.env.E2E_RUN_ID;

	// Graceful degradation: if token or run ID is missing, just return the path unchanged.
	if (!token || !runId) return path;

	// Build the spec-scoped run ID so logs from individual specs are distinguishable.
	// Format: {runId}-{specName} where specName is derived from the test file or caller.
	const specName = process.env.PLAYWRIGHT_TEST_FILE
		? process.env.PLAYWRIGHT_TEST_FILE.replace(/^tests\//, '').replace(/\.spec\.ts$/, '')
		: 'unknown';
	const scopedRunId = `${runId}-${specName}`;

	// Parse the existing hash (if any) so we can compose the params
	const hashIndex = path.indexOf('#');
	const basePath = hashIndex >= 0 ? path.slice(0, hashIndex) : path;
	const existingHash = hashIndex >= 0 ? path.slice(hashIndex + 1) : '';

	// Merge e2e-debug params with any existing hash params using &
	const existingParams = existingHash ? `${existingHash}&` : '';
	const e2eParams = `e2e-debug=${encodeURIComponent(scopedRunId)}&e2e-token=${encodeURIComponent(token)}`;

	return `${basePath}#${existingParams}${e2eParams}`;
}

async function installE2EServerContentOverrideGate(page: any, scope: string = 'local-e2e'): Promise<void> {
	const gateArgs = { key: E2E_LOG_FORWARDING_SESSION_KEY, runId: scope };
	const installGate = ({ key, runId }: { key: string; runId: string }) => {
		if (sessionStorage.getItem(key)) return;
		sessionStorage.setItem(key, JSON.stringify({ runId, token: 'local-e2e' }));
	};
	await page.addInitScript(installGate, gateArgs);
	await page.evaluate(installGate, gateArgs).catch((error: Error) => {
		if (String(error).includes('sessionStorage') || String(error).includes('SecurityError')) return;
		throw error;
	});
}

/**
 * Append a <<<TEST_MOCK:fixture_id>>> marker to a chat message when E2E_USE_MOCKS is set.
 *
 * When tests run with E2E_USE_MOCKS=1, the backend replays a pre-recorded fixture
 * instead of calling real LLM providers and external APIs. This eliminates inference
 * costs and makes tests deterministic.
 *
 * For multi-turn conversations, each message needs its own fixture ID (e.g., "code_gen_turn1",
 * "code_gen_turn2"). The fixture ID maps to a JSON file in backend/apps/ai/testing/fixtures/.
 *
 * An optional speed profile controls the simulated streaming speed:
 *   "slow"    (~60 tps)   — for testing streaming UX behavior
 *   "medium"  (~150 tps)  — realistic for most models
 *   "fast"    (~500 tps)  — simulates fast providers (Cerebras, Groq)
 *   "instant" (0ms delay) — default for CI, fastest execution
 *
 * @param message    The chat message text to send
 * @param fixtureId  Identifier for the fixture file (e.g., "chat_flow_capital")
 * @param speed      Optional speed profile override (default: uses fixture's speed_profile)
 * @returns          Message text, optionally with mock marker appended
 *
 * @example
 *   // Basic usage:
 *   await page.keyboard.type(withMockMarker('Capital of Germany?', 'chat_flow_capital'));
 *
 *   // With speed override for streaming UX tests:
 *   await page.keyboard.type(withMockMarker('Hello', 'chat_scroll_test', 'slow'));
 *
 *   // Multi-turn conversation:
 *   await page.keyboard.type(withMockMarker('Write a function', 'code_gen_turn1'));
 *   // ... wait for response ...
 *   await page.keyboard.type(withMockMarker('Add error handling', 'code_gen_turn2'));
 */
function withMockMarker(message: string, fixtureId: string, speed?: string): string {
	if (process.env.E2E_RECORD_FIXTURES) {
		// Record mode: run real LLMs but capture the response as a fixture file
		return `${message} <<<TEST_RECORD:${fixtureId}>>>`;
	}
	if (process.env.E2E_USE_MOCKS) {
		const speedSuffix = speed ? `:${speed}` : '';
		return `${message} <<<TEST_MOCK:${fixtureId}${speedSuffix}>>>`;
	}
	return message;
}

/**
 * Append a <<<TEST_RECORD:fixture_id>>> marker to a chat message.
 *
 * Used to record a real LLM response as a fixture file. The test runs normally
 * (hitting real APIs) but the backend captures all events and saves them as
 * a fixture JSON file in backend/apps/ai/testing/fixtures/{fixtureId}.json.
 *
 * After recording, the fixture can be replayed with withMockMarker().
 *
 * @param message    The chat message text to send
 * @param fixtureId  Identifier for the fixture file to create
 * @returns          Message text with record marker appended
 */
function withRecordMarker(message: string, fixtureId: string): string {
	return `${message} <<<TEST_RECORD:${fixtureId}>>>`;
}

/**
 * Append a <<<TEST_LIVE_MOCK:group_id>>> marker to a chat message when E2E_USE_LIVE_MOCKS is set.
 *
 * Unlike withMockMarker (which skips the entire pipeline and replays a fixture),
 * live mock mode runs the FULL processing pipeline (preprocessing, main inference,
 * postprocessing, billing) but intercepts external API calls (LLM providers, skill
 * HTTP requests) with cached record-and-replay responses. This tests everything
 * except the parts that cost money.
 *
 * The group_id namespaces cached responses so different test flows don't collide
 * (e.g., "web_search_flow", "travel_search_flow").
 *
 * @param message  The chat message text to send
 * @param groupId  Namespace for cached API responses (e.g., "web_search_flow")
 * @returns        Message text with live mock/record marker appended
 *
 * @example
 *   await page.keyboard.type(withLiveMockMarker('Search for flights to Paris', 'travel_search'));
 */
function withLiveMockMarker(message: string, groupId: string): string {
	const candidateRunId = process.env.E2E_DAILY_AI_RUN_ID;
	const candidateSuffix = candidateRunId ? `:${candidateRunId}` : '';
	if (process.env.E2E_RECORD_LIVE_FIXTURES) {
		// Record mode: run real APIs and cache responses for future replay
		return `${message} <<<TEST_LIVE_RECORD:${groupId}${candidateSuffix}>>>`;
	}
	if (process.env.E2E_USE_LIVE_MOCKS) {
		// Replay mode: use cached API responses (zero cost)
		return `${message} <<<TEST_LIVE_MOCK:${groupId}${candidateSuffix}>>>`;
	}
	// No env var set: send message without marker (real APIs, real costs)
	return message;
}

/**
 * Append a <<<TEST_LIVE_RECORD:group_id>>> marker to a chat message.
 *
 * Used to record real API responses for live mock replay. The test runs the full
 * pipeline with real APIs, but the backend caches all external API responses
 * (LLM calls, skill HTTP requests) as JSON files for future replay.
 *
 * After recording, the cached responses can be replayed with withLiveMockMarker().
 *
 * @param message  The chat message text to send
 * @param groupId  Namespace for cached API responses
 * @returns        Message text with live record marker appended
 */
function withLiveRecordMarker(message: string, groupId: string): string {
	return `${message} <<<TEST_LIVE_RECORD:${groupId}>>>`;
}

/** Append a bounded real-provider marker for the two daily canary specs. */
function withLiveRealMarker(message: string, groupId: string): string {
	return `${message} <<<TEST_LIVE_REAL:${groupId}>>>`;
}

/**
 * Build a deterministic test account email for a given slot number.
 * Used by create-test-account.spec.ts to provision persistent E2E test accounts.
 */
function buildTestAccountEmail(slot: number, domain: string, localName = `testacct${slot}`): string {
	const gmailTestAddress = process.env.GMAIL_TEST_ADDRESS;
	if (gmailTestAddress && gmailTestAddress.includes('@')) {
		const [localPart, gmailDomain] = gmailTestAddress.split('@');
		if (domain.toLowerCase() === gmailDomain.toLowerCase()) {
			return `${localPart}+${localName}@${gmailDomain}`;
		}
	}

	return `${localName}@${domain}`;
}

module.exports = {
	ARTIFACTS_DIRNAME,
	PREVIOUS_RUN_DIRNAME,
	createSignupLogger,
	initStepLog,
	archiveExistingScreenshots,
	createStepScreenshotter,
	setToggleChecked,
	expectVisibleSettingsMenu,
	validateSignupInviteIfRequired,
	cleanupFailedSignupAccount,
	fillStripeCardDetails,
	getSignupTestDomain,
	buildSignupEmail,
	buildTestAccountEmail,
	createGmailClient,
	createEmailClient,
	checkEmailQuota,
	createSignupEmailClient,
	checkSignupEmailQuota,
	configureCloudSignupUiForCi,
	generateTotp,
	assertNoMissingTranslations,
	getTestAccount,
	getIsolatedTestAccount,
	getE2EDebugUrl,
	installE2EServerContentOverrideGate,
	withMockMarker,
	withRecordMarker,
	withLiveMockMarker,
	withLiveRecordMarker,
	withLiveRealMarker
};
