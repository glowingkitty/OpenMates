/**
 * A chat on the timeline page that Claude Code or Codex on a connected computer answers: choosing the
 * agent, answering its questions and reading what the chat shows. Used with the fake agents
 * (local-agent-web-chat.spec.ts) and with the real Claude Code (real-inference-local-agent-web.spec.ts).
 */
import type { Locator, Page } from '@playwright/test';
import { expect } from './cookie-audit';
import { openConversation, sendAsNewCard, writeQuestion } from './timeline-chat';

/** The page follows the system's light or dark look; a test account may have a fixed one. Before the page is opened. */
export const followSystemLook = async (page: Page): Promise<void> => {
	await page.addInitScript(() => localStorage.setItem('theme_mode', 'auto'));
};

/** Shows the page light or dark and makes sure it really is. */
export async function setLook(page: Page, colorScheme: 'light' | 'dark'): Promise<void> {
	await page.emulateMedia({ colorScheme });
	await expect.poll(() => page.getByTestId('tl-ready').evaluate((el) => el.classList.contains('dark')), { message: `the page is ${colorScheme}` }).toBe(colorScheme === 'dark');
	await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity));
}

/** Starts a new chat with the agent and opens it. Gives the chat's id back. */
export async function startAgentChat(page: Page, agent: 'claude' | 'codex', question: string, shoot: (label: string) => Promise<void> = async () => {}): Promise<string> {
	await writeQuestion(page, question);
	await page.getByTestId('tl-model').click();
	const choice = page.locator(`[data-testid="tl-model-agent"][data-agent="${agent}"]`);
	await expect(choice, 'the connected computer is offered').toBeVisible({ timeout: 30_000 });
	await shoot('choose-agent');
	await choice.click();
	await expect(page.getByTestId('tl-agent-where'), 'the computer and folder are named').toBeVisible();
	expect(await page.getByTestId('tl-model').locator('.ml').evaluate((name) => name.scrollWidth - name.clientWidth), 'the name of the agent is whole').toBeLessThanOrEqual(0);
	await shoot('agent-chosen');
	const id = await sendAsNewCard(page, page.getByTestId('tl-send'));
	await openConversation(page, id);
	return id;
}

/** Loads the page again. The page opens the chat by itself; only when it does not, its card is opened. */
export async function reloadAgentChat(page: Page, id: string): Promise<void> {
	await page.reload();
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	const opened = page.locator(`[data-testid="tl-card-screen"][data-card-id="${id}"]`);
	const byItself = await opened.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
	if (!byItself) await openConversation(page, id);
	await expect(opened).toBeVisible({ timeout: 30_000 });
}

/** Sends the next message in the opened chat. */
export async function sayToAgent(page: Page, words: string): Promise<void> {
	const asked = await page.getByTestId('tl-msg-user').count();
	await (await writeQuestion(page, words)).click();
	await expect(page.getByTestId('tl-msg-user')).toHaveCount(asked + 1, { timeout: 60_000 });
}

const question = (page: Page): Locator => page.getByTestId('tl-agent-question');

/** Waits until the agent asks; what it asks for is shown in full. */
export async function agentAsks(page: Page, timeout = 120_000): Promise<string> {
	await expect(question(page)).toBeVisible({ timeout });
	for (const id of ['tl-agent-allow', 'tl-agent-decline']) {
		expect(await page.getByTestId(id).evaluate((button) => {
			const words = document.createRange();
			words.selectNodeContents(button);
			const [inner, outer] = [words.getBoundingClientRect(), button.getBoundingClientRect()];
			return Math.abs(inner.x + inner.width / 2 - outer.x - outer.width / 2);
		}), 'the words stand in the middle of the button').toBeLessThan(2);
	}
	return (await question(page).innerText()).trim();
}

export async function answerAgent(page: Page, allow: boolean): Promise<void> {
	const id = await question(page).getAttribute('data-question');
	await page.getByTestId(allow ? 'tl-agent-allow' : 'tl-agent-decline').click();
	await expect(page.locator(`[data-testid="tl-agent-question"][data-question="${id}"]`), 'the question is settled').toHaveCount(0, { timeout: 60_000 });
}

/** Says yes to every question until the newest answer is finished. Gives the questions back. */
export async function allowUntilAnswered(page: Page, timeout: number, onQuestion: (asked: string, index: number) => Promise<void> = async () => {}): Promise<string[]> {
	const asked: string[] = [];
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		await expect.poll(async () => (await question(page).isVisible()) || (await isAnswered(page)),
			{ message: `the agent asks or finishes; questions so far: ${asked.length}`, timeout: Math.max(1, end - Date.now()), intervals: [500] }).toBe(true);
		if (await question(page).isVisible()) {
			const words = await agentAsks(page);
			await onQuestion(words, asked.length);
			asked.push(words);
			await answerAgent(page, true);
		} else if (await isAnswered(page)) return asked;
	}
	throw new Error(`The agent did not finish; questions so far: ${asked.length}`);
}

/** The newest question has a finished answer behind it, and the agent no longer works. */
async function isAnswered(page: Page): Promise<boolean> {
	if (await page.getByTestId('tl-agent-stop').count()) return false;
	const order = await page.locator('[data-testid="tl-msg-user"], [data-testid="tl-msg-assistant"]').evaluateAll((all) =>
		all.map((one) => ({ answer: one.getAttribute('data-testid') === 'tl-msg-assistant', streaming: one.getAttribute('data-streaming') === 'true' })));
	const last = order.at(-1);
	return !!last?.answer && !last.streaming;
}

/** What the opened chat says: questions, finished answers, the line of the steps above them and the names under them, in order. */
export async function shownChat(page: Page): Promise<{ questions: string[]; answers: string[]; steps: string[]; models: string[] }> {
	const texts = async (id: string): Promise<string[]> => {
		const words: string[] = [];
		for (const one of await page.getByTestId(id).all()) {
			// The words of a message are built when it comes near the view.
			await one.scrollIntoViewIfNeeded();
			await expect(one).not.toHaveText('');
			words.push((await one.innerText()).replace(/\s+/g, ' ').trim());
		}
		return words;
	};
	return { questions: await texts('tl-msg-user'), answers: await texts('tl-msg-assistant'), steps: await texts('tl-steps-line'), models: await texts('tl-msg-model') };
}

/** How often this page used the picture the agent wrote, and how often the picture service was asked instead. */
export const agentPictures = (page: Page): Promise<{ own: number; service: number }> => page.evaluate(() => ({
	own: Number(localStorage.getItem('openmates.localAgents.pictures.own') ?? 0),
	service: Number(localStorage.getItem('openmates.localAgents.pictures.service') ?? 0)
}));
