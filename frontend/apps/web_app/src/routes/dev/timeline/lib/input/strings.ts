/**
 * Wording of the input area (three buttons, text field, plus menu, model choice, dictation).
 * English only, taken verbatim from the prototype (docs/design-concepts/timeline-2026-12).
 */
export const S = {
	type: 'Type',
	mic: 'Tap to call, hold to dictate',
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
	callsNotBuilt: 'Calls: not built yet',
	dictationLocked: 'Dictation locked. Tap the microphone to stop.',
	slideToLock: 'Slide up to lock',
	listening: 'Listening',
	dropHere: 'Drop to add',
	notSent: 'Not sent. Try again',
	sentToChat: 'Sent to the chat',
	drawingSent: 'Your drawing is in the chat',
	dictationFailed: 'Dictation stopped'
} as const;
