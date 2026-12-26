// contract-test-file: tooling
/** The words a card takes from an answer of a call: the marks for the voice are never among them. */
import { describe, expect, it, vi } from 'vitest';
import { cardAnswer } from '../pictures/answer/cardAnswer';
import { wordsOf } from './result';

// The unit setup does not resolve the package by name: this is the real one, by path.
vi.mock('@openmates/ui/src/message_parsing/voiceDeliveryCues', () =>
	import('../../../../../../../../packages/ui/src/message_parsing/voiceDeliveryCues')
);
// Only results use these; the answers here have none.
vi.mock('@repo/ui', () => ({ embedStore: {} }));
vi.mock('@openmates/ui/src/components/embeds/images/cardImageFile', () => ({ cardImageFile: vi.fn() }));
vi.mock('@openmates/ui/src/components/embeds/images/imageEmbedCrypto', () => ({ fetchAndDecryptImage: vi.fn() }));
vi.mock('@openmates/ui/src/components/embeds/generatedMediaGroup', () => ({ generatedMediaChildIds: vi.fn(), isGeneratedMediaSkill: vi.fn() }));
vi.mock('@openmates/ui/src/services/embedFullscreenResolver', () => ({ resolveRegistryKey: vi.fn() }));
vi.mock('@openmates/ui/src/services/embedResolver', () => ({ decodeToonContent: vi.fn(), extractEmbedReferences: () => [], resolveEmbed: vi.fn() }));
vi.mock('@openmates/ui/src/services/encryption/mediaEncryption', () => ({ hasMediaEncryptionMetadata: vi.fn() }));

const card = (markdown: string) => cardAnswer([wordsOf(markdown)], 'chat');

describe('an answer of a call', () => {
	it('gives the same card as the typed one', () => {
		const typed = 'Use two cups of water for one cup of rice.';
		expect(card(`<!-- voice:thoughtful -->${typed}`)).toEqual(card(typed));
		expect(card(`You want to know the right amount of water for rice.\n\n<!-- voice:curious -->${typed}`)).toEqual(card(typed));
		expect(card(typed)).toMatchObject({ layout: 'answer', heading: 'Use two cups of water for one cup of rice' });
	});

	it('has no mark in its steps', () => {
		const steps = 'Do this:\n\n1. Rinse the rice\n2. Add two cups of water\n3. Cook for 15 minutes';
		expect(card(steps.replace('Rinse', '<!-- voice:excited -->Rinse'))).toEqual(card(steps));
	});

	it('keeps a mark that is written as code', () => {
		expect(wordsOf('Write `<!-- voice:curious -->` first.')).toBe('Write `<!-- voice:curious -->` first.');
	});
});
