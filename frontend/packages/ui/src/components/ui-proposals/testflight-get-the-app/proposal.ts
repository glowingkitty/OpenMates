import type { UiProposal } from '../types';

/** Owner request 22 Dec (TASK-8596): promote the public TestFlight beta on the landing page and in the web app. */
const proposal: UiProposal = {
  title: 'Public TestFlight beta: landing header, Get-the-app section, newsletter, web app hint (A notice or B card)',
  summary:
    'On iPhone/iPad the landing header shows a "Get the app" pill with a smaller "Open web app" link; Mac and others stay unchanged. A new section explains TestFlight and links to the public beta; the newsletter loses its Apple beta option. In the web app, option A is a one-time notice, option B (recommended) a small dismissible card below the example chats. Neither shows inside the native app.',
  reuses: [
    'public-site PublicSiteHeader (header pill and layout)',
    'public-site NewsletterSignup layout (Get-the-app section follows its grid and type scale)',
    'Notification (option A, existing toast with primary and secondary action)',
    'welcome/StartScreenUpcomingEntry pill (option B card) inside the start-screen row harness'
  ],
  before: { component: 'ui-proposals/testflight-get-the-app/Before' },
  after: { component: 'ui-proposals/testflight-get-the-app/After' },
  width: 430,
  height: 2400
};

export default proposal;
