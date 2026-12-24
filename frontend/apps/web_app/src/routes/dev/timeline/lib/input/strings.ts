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
	message: 'Message',
	plus: { photo: 'Photo', camera: 'Camera', file: 'File', sketch: 'Sketch', screen: 'Screen' },
	model: {
		auto: ['Auto', 'Picks the right model for each message'],
		fast: ['Fast', 'For short questions'],
		thorough: ['Thorough', 'For difficult work'],
		choose: ['Choose a model', 'All models, with prices'],
		listTitle: 'Choose a model'
	},
	dictationLocked: 'Dictation locked. Tap the microphone to stop.',
	slideToLock: 'Slide up to lock',
	listening: 'Listening',
	dropHere: 'Drop to add',
	/** While the check for personal data runs, before anything is sent. */
	checking: 'Checking your message',
	notSent: 'Not sent yet. Tap to try again.',
	/** On top, about words that wait in the draft of the card that was left. */
	notSentElsewhere: 'Not sent. Try again',
	cannotAdd: (name: string): string => `${name} cannot be added`,
	sentToChat: 'Sent to the chat',
	drawingSent: 'Your drawing is in the chat',
	dictationFailed: 'Dictation stopped'
} as const;
