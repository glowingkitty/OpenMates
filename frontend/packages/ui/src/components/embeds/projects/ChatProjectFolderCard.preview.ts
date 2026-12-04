// figma-visual-proof: not-required — the folder card has no Figma frame; verified in the chat-project-folder-card component preview screenshots.
const file = (path: string, change: 'new' | 'changed', n: number) => ({
  embedId: `preview-file-${n}`, path, change, status: 'finished' as const, language: 'typescript', lineCount: 12,
  codeContent: 'export const value = 1;',
});
const finished = [
  file('web-app/src/App.tsx', 'changed', 1),
  file('web-app/src/components/Header.tsx', 'new', 2),
  file('web-app/src/components/Footer.tsx', 'new', 3),
  file('web-app/src/styles/theme.css', 'changed', 4),
  file('web-app/package.json', 'changed', 5),
  file('README.md', 'new', 6),
];
const standard = {
  items: [...finished, file('docs/setup.md', 'new', 7)],
  isMobile: false,
  onOpenFile: () => window.dispatchEvent(new CustomEvent('chat-project-folder-card-open')),
};
export default standard;
export const variants = {
  streaming: {
    ...standard,
    items: [...finished, { ...file('web-app/src/main.tsx', 'new', 7), status: 'processing' as const }],
  },
};
