import type { ProjectCreationLocation } from '../../stores/projectCreationLocations';

const cloud: ProjectCreationLocation = {
  chatId: 'recipe-chat', requestId: 'recipe-location', name: 'Recipe planning',
  machines: [], selected: 'cloud', countdownSeconds: 0,
};
const desktop = { id: 'desktop', label: "Marco's Mac" };
const laptop = { id: 'laptop', label: 'Studio laptop' };
const choose = (destination: string) => {
  window.dispatchEvent(new CustomEvent('preview-project-location', { detail: destination }));
};

export default { entry: cloud };
export const variants = {
  online: { entry: { ...cloud, selected: undefined, machines: [desktop], countdownSeconds: 4, choose } },
  several: { entry: { ...cloud, selected: undefined, machines: [laptop, desktop], countdownSeconds: 4, choose } },
};
