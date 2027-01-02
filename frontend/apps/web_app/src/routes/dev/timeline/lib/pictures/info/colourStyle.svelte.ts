/** The person's colour style for all pictures. Every picture on the screen follows a change at once. */
import { OWN_HUE, type ColourStyle } from './colours';

export const colourStyle = $state<{ style: ColourStyle; hue: number }>({ style: 'colourful', hue: OWN_HUE });
