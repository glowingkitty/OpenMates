import { describe, expect, it } from 'vitest';
import { projectFolderEntries } from '../projectFolderEntries';

describe('projectFolderEntries', () => {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it('lists root files and the top folder of nested files once, in first-seen order', () => {
    expect(projectFolderEntries(['index.html', 'src/app.js', 'src/weekly.js', 'test/app.test.js', './README.md']))
      .toEqual([
        { kind: 'file', name: 'index.html', detail: 'File' },
        { kind: 'folder', name: 'src', detail: 'Folder' },
        { kind: 'folder', name: 'test', detail: 'Folder' },
        { kind: 'file', name: 'README.md', detail: 'File' },
      ]);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  it('skips empty paths', () => {
    expect(projectFolderEntries(['', '  ', '/'])).toEqual([]);
  });
});
