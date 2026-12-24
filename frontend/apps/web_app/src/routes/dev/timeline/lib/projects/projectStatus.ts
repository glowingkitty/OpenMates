/**
 * Status line of a project tile: "Needs you" when one of its chats waits for input, else how many
 * run, else "Quiet". Read from the timeline's own cards of the project's chats (real state only).
 */
import type { ProjectContents } from '../data/projectContents.svelte';
import { projectChats } from '../data/projectContents.svelte';
import { timelineCard } from './chatCards';
import { S } from './strings';

export function projectStatus(contents: ProjectContents | undefined): { text: string; ask: boolean } {
	if (!contents) return { text: '', ask: false };
	const cards = projectChats(contents).map((i) => timelineCard(i.target_id));
	if (cards.some((c) => c?.state === 'needs_you')) return { text: S.needsYou, ask: true };
	const running = cards.filter((c) => c?.state === 'running').length;
	return { text: running ? S.running(running) : S.quiet, ask: false };
}

/** Picture urls of the project's chats from the timeline cards, newest first. */
export function chatPictures(contents: ProjectContents | undefined, limit: number): string[] {
	if (!contents) return [];
	const urls: string[] = [];
	for (const item of projectChats(contents)) {
		const url = timelineCard(item.target_id)?.picture?.url;
		if (url) urls.push(url);
		if (urls.length >= limit) break;
	}
	return urls;
}
