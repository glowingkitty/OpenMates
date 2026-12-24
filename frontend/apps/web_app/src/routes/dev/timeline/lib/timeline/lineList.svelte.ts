/** Whether the list of the line on the left is open; app notices wait while it is (shell/Notices.svelte). */
class LineList {
	open = $state(false);
}
export const lineList = new LineList();
