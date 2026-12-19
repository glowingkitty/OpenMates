import type { UiProposal } from '../types';

/** Owner request 19 Dec: the iOS Share extension looks like the web message input. */
const proposal: UiProposal = {
	title: 'iOS Share sheet: destination picker above the OpenMates message input',
	summary:
		'The Share extension shows a small destination picker (New chat plus up to 5 recent chats, one selected) above the same rounded message field as on the web. The shared link and photo sit inside the field as the existing embed previews, with the web send button. Sized for an iPhone share sheet.',
	reuses: [
		'embeds/web/WebsiteEmbedPreview (shared link)',
		'embeds/images/ImageEmbedPreview (shared photo)',
		'enter_message/CompactSendButton (send button)',
		'MessageInput.styles.css .message-field look (background, 24px radius, shadow, placeholder text) re-used as copied rules because the real MessageInput needs the chat stores'
	],
	before: null,
	after: { component: 'ui-proposals/share-sheet-composer/After' },
	width: 390,
	height: 640
};

export default proposal;
