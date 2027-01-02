/**
 * Wording of the input area (three buttons, text field, plus menu, model choice, dictation).
 * English only, taken verbatim from the prototype (docs/design-concepts/timeline-2026-12).
 */
export const S = {
	type: 'Type',
	mic: 'Dictate',
	micCall: 'Tap to call, hold to dictate',
	add: 'Add something',
	close: 'Close',
	send: 'Send',
	dictate: 'Dictate',
	placeholder: 'Write something',
	/** Above the beginning of a message that a link brought along. */
	fromLink: 'Finish the sentence, or tap the microphone and say it.',
	call: 'Call',
	message: 'Message',
	plus: { photo: 'Photo', camera: 'Camera', file: 'File', sketch: 'Sketch', screen: 'Screen' },
	model: {
		auto: ['Auto', 'Picks the right model for each message'],
		fast: ['Fast', 'For short questions'],
		thorough: ['Thorough', 'For difficult work'],
		choose: ['Choose a model', 'All models, with prices'],
		listTitle: 'Choose a model',
		onComputer: (computer: string): string => `On your ${computer}, with your own plan`,
		noCredits: 'Uses no credits'
	},
	/** Above the words, when a program on the person's computer answers. */
	where: (computer: string, folder: string): string => [computer, folder].filter(Boolean).join(', '),
	changeFolder: 'Change the folder',
	dictationLocked: 'Dictation locked. Tap the microphone to stop.',
	slideToLock: 'Slide up to lock',
	listening: 'Listening',
	dropHere: 'Drop to add',
	/** Private details that were found in the words while typing. */
	private: {
		hidden: (count: number): string => (count === 1 ? '1 private detail hidden from the AI' : `${count} private details hidden from the AI`),
		share: 'Share this time',
		never: {
			name: 'Never hide this name',
			address: 'Never hide this address',
			number: 'Never hide this number',
			other: 'Never hide this'
		},
		notRemembered: 'This could not be remembered. It is shared this time.'
	},
	/** While the check for personal data runs, before anything is sent. */
	checking: 'Checking your message',
	notSent: 'Not sent yet. Tap to try again.',
	/** In front of the reason, when only an account helps. */
	notSentYet: 'Not sent yet.',
	/** On top, about words that wait in the draft of the card that was left. */
	notSentElsewhere: 'Not sent. Try again',
	thisResult: 'This result',
	cannotAdd: (name: string): string => `${name} cannot be added`,
	sentToChat: 'Sent to the chat',
	drawingSent: 'Your drawing is in the chat',
	dictationFailed: 'Dictation stopped'
} as const;
