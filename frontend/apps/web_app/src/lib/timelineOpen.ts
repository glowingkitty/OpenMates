/**
 * The timeline on production addresses: closed, unless the web app was built with
 * VITE_TIMELINE_OPEN=1. The switch opens this one page only; every other page under /dev and
 * the timeline's own sub-pages stay closed there. Read by the /dev layout, the timeline page
 * and the server hook that allows microphone and camera.
 */
const TIMELINE_PATH = '/dev/timeline';

export const timelineOpen = (): boolean => import.meta.env.VITE_TIMELINE_OPEN === '1';

/** Whether the switch opens the page at this path. */
export const opensTimeline = (pathname: string): boolean => timelineOpen() && pathname === TIMELINE_PATH;
