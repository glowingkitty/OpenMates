/** The new look of the legal documents: the same words in the same order, cut into parts to tap. */
import { expect, test } from 'vitest';
import { buildImprintContent, buildPrivacyPolicyContent, buildTermsOfUseContent } from '@repo/public-site/legal/buildLegalContent';
import { imprintChat } from '@repo/public-site/legal/documents/imprint';
import { privacyPolicyChat } from '@repo/public-site/legal/documents/privacy-policy';
import { termsOfUseChat } from '@repo/public-site/legal/documents/terms-of-use';
import { legalTranslate } from '@repo/public-site/legal/legalLocale';
import { legalPage, legalText } from '@repo/public-site/legal/legalPage';

const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

for (const locale of ['en', 'de'] as const) {
	const t = (key: string) => legalTranslate(locale, key);
	const documents = {
		privacy: buildPrivacyPolicyContent(t, { lastUpdated: privacyPolicyChat.metadata.lastUpdated, locale }),
		terms: buildTermsOfUseContent(t, { lastUpdated: termsOfUseChat.metadata.lastUpdated, locale }),
		imprint: buildImprintContent(t)
	};
	for (const slug of ['privacy', 'terms', 'imprint'] as const) {
		// contract-test: supporting surface=gui.web assertions=marketing-landing.public-content
		test(`${slug} in ${locale} keeps every word, and every part has its own address`, () => {
			expect(documents[slug]).toContain(t({ privacy: privacyPolicyChat, terms: termsOfUseChat, imprint: imprintChat }[slug].title));
			const { intro, parts } = legalPage(documents[slug], slug, t);
			expect(words([intro, ...parts.map((part) => part.html)].join(' '))).toBe(words(legalText(documents[slug])));
			expect(new Set(parts.map((part) => part.id)).size).toBe(parts.length);
			if (slug === 'privacy') expect(parts.map((part) => part.id)).toContain('providers');
		});
	}
}
