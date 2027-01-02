/**
 * Which results have a page of their own in the frame (design "What was done for an answer") and what
 * stands on it: picture, title, one line, up to three facts, content, and the main button. Everything
 * is read from the stored result; what it does not have is left out. Kinds that are not listed keep
 * the current app's full view. Pure, so that every kind can be tested.
 */
import type { Component } from 'svelte';
import { foundOf, type StepFound } from '../chat/stepFound';
import { text, type Content } from '../pictures/results/fields';
import { codePage } from './codeFile';
import { documentPage } from './documentFile';
import { connectionsPage } from './connections.svelte';
import { eventPage, eventsPage } from './events.svelte';
import { searchPage } from './foundPages.svelte';
import { placePage, placesPage, type Pin } from './places.svelte';
import { sheetPage } from './sheetFile';
import { S } from './strings';
import { connectionPage } from './tripPage';
import type { Point } from './trip';
import WebsiteText from './WebsiteText.svelte';

export interface MainButton {
	label: string;
	/** A page that opens in a new tab. */
	href: string;
}

export interface ResultPage {
	/** Tells two pages apart that follow each other in the same frame, so the second starts at its top. */
	id?: string;
	/** Name in the header when it is not the app's. */
	name?: string;
	/** App whose name and symbol stand in the header. */
	app: string;
	/** A list of results: no picture on top, and on a laptop the whole width. */
	list?: boolean;
	/** Own picture, or the icon it falls back to; a list shows it only where it stands small above the chat. */
	readonly picture: Omit<StepFound, 'embedId' | 'type'>;
	/** A map in place of the picture. */
	readonly pins?: Pin[];
	/** Lines on that map. */
	lines?: Point[][];
	/** Neither picture nor map on top, in the width of a page. */
	plain?: boolean;
	/** A white sheet of paper, in both themes; its name and line stand in the header. */
	paper?: boolean;
	/** A grid from edge to edge that moves in both directions; its name and line stand in the header. */
	grid?: boolean;
	title: string;
	readonly source: string;
	facts: [value: string, name: string][];
	/** What the pen offers: the text marker and the colours, or only the colours. Left out when there is nothing to mark. */
	pen?: 'text' | 'colours';
	go?: MainButton;
	/** Test id of the button in the current app's view that the main button presses, when `go` is not known yet. */
	goInView?: string;
	/** What that button starts happens in the current app's view: the page steps aside, and Back leads to it again. */
	goShowsView?: boolean;
	/** Test id of the view's button that the download button in the header presses. */
	download?: string;
	/** Test id of the view's button that the floating edit button presses; it shows only while the view offers it. */
	edit?: string;
	/** Entry of the menu that shows the current app's view, for what only that can do; Back leads to the page again. */
	inView?: string;
	/** Left out when the picture and the lines above say it all. */
	body?: Component<{ content: Content; used: string; id?: string }>;
	content: Content;
	/** The words the answer refers to; marked in blue. */
	used: string;
	/** How far it was scrolled, for the way back to it. */
	top?: number;
	/** Ends what it is still reading. */
	close?: () => void;
}

/** Only addresses of web pages become a button. */
const pageAddress = (content: Content, field = 'url'): string => {
	const url = text(content, field);
	return /^https?:\/\//i.test(url) && URL.canParse(url) ? url : '';
};

function website(content: Content, used: string): ResultPage | null {
	const href = pageAddress(content);
	const picture = foundOf('web', 'search', content);
	if (!href || !picture) return null;
	return {
		app: 'web',
		picture,
		title: picture.title,
		source: new URL(href).hostname.replace(/^www\./, ''),
		facts: [],
		pen: 'text',
		go: { label: S.openWebsite, href },
		body: WebsiteText,
		content,
		used
	};
}

/** A picture found on a website (drawing l10): who made it is named when that is stored. */
function foundPicture(content: Content): ResultPage | null {
	const href = pageAddress(content, 'source_page_url');
	const picture = foundOf('images', 'search', content);
	if (!picture?.image || !picture.title) return null;
	return {
		app: 'images',
		picture,
		title: picture.title,
		source: [picture.detail, text(content, 'attribution')].filter((words) => words && words !== picture.title).join(', '),
		facts: [],
		pen: 'colours',
		go: href ? { label: S.openSource, href } : undefined,
		content,
		used: ''
	};
}

const PAGES: Record<string, (content: Content, used: string, chatId: string, locale?: string) => ResultPage | null> = {
	'web-website': website,
	'code-code': codePage,
	'docs-doc': documentPage,
	'sheets-sheet': sheetPage,
	'images-image-result': foundPicture,
	'app:web:search': (content, _used, chatId, locale) => searchPage('web', content, chatId, locale),
	'events-event': (content, _used, _chatId, locale) => eventPage(content, locale),
	'app:events:search': (content, _used, chatId, locale) => eventsPage(content, chatId, locale),
	'maps-place': (content, _used, _chatId, locale) => placePage(content, locale),
	'app:maps:search': (content, _used, chatId, locale) => placesPage(content, chatId, locale),
	'travel-connection': (content, _used, _chatId, locale) => connectionPage(content, locale),
	'app:travel:search_connections': (content, _used, chatId, locale) => connectionsPage(content, chatId, locale),
	'app:images:search': (content, _used, chatId, locale) => searchPage('images', content, chatId, locale)
};

/**
 * `key`: name of the embed in the app's registry; `chatId`: the chat the result was made in.
 * Null: the current app's view is shown.
 */
export const resultPage = (key: string, content: Content, used = '', chatId = '', locale?: string): ResultPage | null =>
	PAGES[key]?.(content, used.trim(), chatId, locale) ?? null;
