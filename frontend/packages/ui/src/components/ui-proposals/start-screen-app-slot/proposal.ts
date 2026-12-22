import type { UiProposal } from '../types';
import rejectedCard from './rejected-card.png';

/** Owner feedback 22 Dec (TASK-8596): the three-line app card was too tall; one slot, appointment size. */
const directory = 'ui-proposals/start-screen-app-slot';
const proposal: UiProposal = {
  title: 'Start screen: one row for the app card or the next appointment',
  summary:
    'The app card now has exactly the appointment pill\'s size and style: "Get the app" and "Beta for Apple devices", one line each. Only one row shows: the app card first, the appointment after the X closes it. Suggestion: an appointment due within 24 hours takes the row first; the card returns afterwards unless closed.',
  reuses: ['welcome/StartScreenUpcomingEntry (pill variant, unchanged)', 'welcome/StartScreenUpcomingSlot (picks app card or appointment)'],
  before: { component: `${directory}/Before` },
  beforeCapture: { url: rejectedCard, width: 311, top: 0 },
  after: { component: `${directory}/After` },
  width: 375,
  height: 720
};

export default proposal;
