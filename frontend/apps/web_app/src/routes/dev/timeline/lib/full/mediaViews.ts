/**
 * Pictures, PDFs and recordings announce a tap with their own document events instead of
 * "embedfullscreen". This turns each of them into the existing full view and what it is given,
 * the same values the current app passes.
 */
import type { Component } from 'svelte';
import type { ResultPage } from './resultPages';
import { loadFullscreenComponent } from '@openmates/ui/src/services/embedFullscreenResolver';

export interface OpenView {
	embedId: string;
	/** What a question about it names when it is no embed: a Wikipedia article (article.svelte.ts). */
	readonly mention?: string;
	testId?: string;
	/** Kind of the embed, for a question about it. */
	type?: string;
	/** The result's own page in the frame; without it the current app's view is shown. */
	readonly page?: ResultPage | null;
	/** Left out when the page is all there is. */
	load?: () => Promise<Component | null>;
	props?: Record<string, unknown>;
}

type Detail = Record<string, unknown>;

const registered = (key: string, decodedContent: Detail): Omit<OpenView, 'embedId'> => ({
	load: () => loadFullscreenComponent(key),
	props: { data: { decodedContent } }
});

const VIEWS: Record<string, (d: Detail) => Omit<OpenView, 'embedId'>> = {
	imagefullscreen: (d) =>
		registered('image', {
			src: d.src,
			s3_base_url: d.s3BaseUrl,
			files: d.s3Files,
			aes_key: d.aesKey,
			aes_nonce: d.aesNonce,
			filename: d.filename,
			is_authenticated: d.isAuthenticated,
			file_size: d.fileSize,
			file_type: d.fileType,
			ai_detection: d.aiDetection ?? null
		}),
	pdffullscreen: (d) => registered('pdf', { filename: d.filename, page_count: d.pageCount }),
	recordingfullscreen: (d) =>
		registered('recording', {
			transcript: d.transcript,
			title: d.title,
			transcript_original: d.transcriptOriginal,
			transcript_corrected: d.transcriptCorrected,
			use_corrected: d.useCorrected,
			correction_model: d.correctionModel,
			blob_url: d.blobUrl,
			previewAudioUrl: d.previewAudioUrl,
			filename: d.filename,
			duration: d.duration,
			waveform: d.waveform,
			s3_files: d.s3Files,
			s3_base_url: d.s3BaseUrl,
			aes_key: d.aesKey,
			aes_nonce: d.aesNonce,
			model: d.model
		}),
	pdfreadfullscreen: (d) => ({
		load: async () =>
			(await import('@openmates/ui/src/components/embeds/pdf/PdfReadEmbedFullscreen.svelte')).default as unknown as Component,
		props: { filename: d.filename, pagesReturned: d.pagesReturned, pagesSkipped: d.pagesSkipped, textContent: d.textContent }
	}),
	pdfsearchfullscreen: (d) => ({
		load: async () =>
			(await import('@openmates/ui/src/components/embeds/pdf/PdfSearchEmbedFullscreen.svelte')).default as unknown as Component,
		props: { filename: d.filename, query: d.query, totalMatches: d.totalMatches, truncated: d.truncated, matches: d.matches }
	})
};

/** Listens for all of these events; returns the function that stops listening. */
export function watchMedia(open: (view: OpenView) => void): () => void {
	const onEvent = (e: Event): void => {
		const detail = ((e as CustomEvent<Detail | null>).detail ?? {}) as Detail;
		open({ embedId: String(detail.embedId ?? '').replace(/^embed:/, ''), ...VIEWS[e.type](detail) });
	};
	const names = Object.keys(VIEWS);
	for (const name of names) document.addEventListener(name, onEvent);
	return () => {
		for (const name of names) document.removeEventListener(name, onEvent);
	};
}
