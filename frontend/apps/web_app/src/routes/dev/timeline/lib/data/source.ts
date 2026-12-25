/**
 * Where the timeline gets its chats from: starting, paging in older chats, reading the projects
 * again, forgetting everything after a sign-out. Screens import these four from here, so a test can stand in for the source of the chats
 * without touching the screens. No logic of its own.
 */
export { forgetTimeline, loadOlder, reloadProjects, startTimeline } from './cards.svelte';
