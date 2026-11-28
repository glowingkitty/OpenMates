/**
 * Preview mock data for SlideCanvas.
 * Access at: /dev/preview/embeds/slides/SlideCanvas
 */
import { parseSlidesMarkup } from './slidesMarkup';
import { hostileDeck, sampleDeck } from './slidesPreviewFixture';

function props(source: string, slideIndex = 1) {
  const result = parseSlidesMarkup(source);
  if (!('deck' in result)) throw new Error(`fixture deck does not parse: ${result.reason}`);
  const { deck } = result;
  return { slide: deck.slides[slideIndex] ?? deck.slides[0], width: deck.width, height: deck.height, template: deck.template, animated: false, motion: false };
}

/** Notepad with a body, a visible to-do and a hidden notepad and to-do (not rendered). */
const interactiveDeck = `<deck title="Interactive" aspect="16:9" template="builtin:plain">
  <slide id="s1">
    <notepad id="e1" x="80" y="80" w="860" h="260" title="Ideas">Line one
Line two</notepad>
    <todo id="e2" x="1000" y="80" w="800" h="240" title="Next"><item done="true">Visible item</item></todo>
    <notepad id="e3" x="80" y="400" w="860" h="260" title="Secret" hidden="true">Hidden body</notepad>
    <todo id="e4" x="1000" y="400" w="800" h="240" title="Private" hidden="true"><item done="false">Hidden item</item></todo>
  </slide>
</deck>
`;

/** Text boxes too small for their text: a slight overflow (shrinks to fit) and a heavy one (stays visible). */
const overflowDeck = `<deck title="Overflow" aspect="16:9" template="builtin:plain">
  <slide id="s1">
    <text id="e1" x="80" y="80" w="1760" h="100" role="title" size="72">A workshop title that is a little too long for one line</text>
    <text id="e2" x="80" y="400" w="700" h="100" role="body" size="40">Far too much text for this small box: bring a laptop, install the command line tool, run the server setup with your key and ask questions at any time. We set up the assistant together, connect your own model key, try the first chats, look at how the data stays private on your server and finish with an open round of questions and next steps for your own setup at home.</text>
  </slide>
</deck>
`;

/** Default props: a 16:9 content slide */
const defaultProps = props(sampleDeck('16:9'));
export default defaultProps;

export const variants = {
  aspect16x10: props(sampleDeck('16:10')),
  aspect4x3: props(sampleDeck('4:3')),
  title: props(sampleDeck('16:9'), 0),
  twoColumn: props(sampleDeck('16:9'), 2),
  quote: props(sampleDeck('16:9'), 3),
  hostile: props(hostileDeck, 0),
  interactive: props(interactiveDeck, 0),
  overflow: props(overflowDeck, 0)
};
