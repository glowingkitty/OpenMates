import { authStore } from '../../../stores/authStore';
import { webSocketService } from '../../../services/websocketService';
import { interactiveHtmlFixture } from './interactiveHtmlPreviewFixture';

/**
 * Preview mock data for CodeEmbedFullscreen.
 * figma-visual-proof: not-required. Fixtures exercise revision events on the existing viewer.
 *
 * This file provides sample props and named variants for the component preview system.
 * Access at: /dev/preview/embeds/code/CodeEmbedFullscreen
 */

const sampleCode = `import { onMount } from 'svelte';
import { browser } from '$app/environment';

interface Props {
  title: string;
  items: string[];
  onSelect?: (item: string) => void;
}

let { title, items, onSelect }: Props = $props();

let searchQuery = $state('');
let isExpanded = $state(false);

let filteredItems = $derived(
  items.filter(item =>
    item.toLowerCase().includes(searchQuery.toLowerCase())
  )
);

onMount(() => {
  if (browser) {
    console.log('Component mounted in browser');
  }
});

function handleSelect(item: string) {
  onSelect?.(item);
  isExpanded = false;
}`;


const diffFileLines = Array.from({ length: 30 }, (_, i) => `const row${i + 1} = ${i + 1};`);
diffFileLines[17] = 'const total = rows.length + 1;';
diffFileLines[18] = 'const label = `Total: ${total}`;';
const diffPatch = [
  '@@ -15,8 +15,8 @@',
  ' const row15 = 15;',
  ' const row16 = 16;',
  ' const row17 = 17;',
  '-const row18 = 18;',
  '+const total = rows.length + 1;',
  '-const row19 = 19;',
  '+const label = `Total: ${total}`;',
  ' const row20 = 20;',
  ' const row21 = 21;',
  ' const row22 = 22;',
].join('\n');

/** Default props — shows a fullscreen code view */
const codeData = (code: string, language: string, filename: string, lineCount: number) => ({
	decodedContent: { code, language, filename, line_count: lineCount },
	attrs: { type: 'code-code' }
});

const defaultProps = {
	data: codeData(sampleCode, 'typescript', 'SearchableList.svelte', 32),
	embedId: 'preview-code-fullscreen-1',
	onClose: () => {},
	projectFileLink: null,
	hasPreviousEmbed: true,
	hasNextEmbed: true,
	onNavigatePrevious: () => {},
	onNavigateNext: () => {}
};

const projectCodeProps = {
  ...defaultProps,
  data: codeData('def greet(name):\n    return f"Hello, {name}!"\n', 'python', 'greet.py', 2),
  embedId: 'preview-project-code',
  projectId: 'preview-project',
  hasPreviousEmbed: false,
  hasNextEmbed: false,
};

export default defaultProps;

/** Named variants for different component states */
export const variants = {
  /** Live sandboxed HTML visual with escape probes; opens on the visual. */
  interactiveHtml: {
    ...defaultProps,
    data: codeData(interactiveHtmlFixture(false), 'html', 'orbit.html', 55),
    embedId: 'preview-interactive-html-fullscreen',
    hasPreviousEmbed: false,
    hasNextEmbed: false,
  },
  /** Real Code Run selection with API responses supplied by the focused component test. */
  pythonDependencies: {
    ...defaultProps,
    data: codeData('import sympy\nimport numpy\nimport matplotlib.pyplot as plt\nfrom IPython.display import display\nprint(numpy.arange(3))', 'python', 'math_demo.py', 5),
    embedId: 'preview-python-dependencies',
    chatId: 'preview-code-run-chat',
    hasPreviousEmbed: false,
    hasNextEmbed: false,
  },
	/** A Project code file opened from its Project: the header shows the round Edit button. */
	editableInProject: projectCodeProps,
  revisionInProject: projectCodeProps,
	/** Single embed — no navigation arrows */
	singleEmbed: {
		...defaultProps,
		hasPreviousEmbed: false,
		hasNextEmbed: false
	},

	/** Long code — tests scrolling behavior */
	longCode: {
		...defaultProps,
		data: codeData(Array.from(
			{ length: 100 },
			(_, i) => `line_${i + 1} = "content for line ${i + 1}"`
		).join('\n'), 'python', 'long_file.py', 100)
	},

	/** Virtual file streamed from a connected project source. */
	remoteSource: {
		data: {
			decodedContent: {
				type: 'remote_file_preview',
				code: sampleCode,
				filename: 'SearchableList.svelte',
				language: 'svelte',
				line_count: 32,
				remote_source_label: 'Studio Mac'
			},
			attrs: {
				type: 'code-code',
				virtual: true
			}
		},
		embedId: 'remote:studio-mac:SearchableList.svelte',
		onClose: () => {},
		projectFileLink: null,
		hasPreviousEmbed: false,
		hasNextEmbed: false
	},
	/** BEFORE (for owner review): an edit fence as it looked before the change, raw diff text. */
	diffBeforeRawText: {
		...defaultProps,
		data: codeData(diffPatch, 'diff', '', 11),
		embedId: 'preview-diff-before-raw',
		hasPreviousEmbed: false,
		hasNextEmbed: false
	},
	/** Project file edit: the full file with added lines green and removed lines red. */
	diffFullFile: {
		...defaultProps,
		data: codeData(diffPatch, 'diff', 'src/report.ts', 11),
		embedId: 'preview-diff-full-file',
		projectFileLink: { projectId: 'preview-project', path: 'src/report.ts' },
		diffFileText: diffFileLines.join('\n') + '\n'
	},
	/** Project file edit whose file cannot be loaded: the hunks in the same file-view style. */
	diffHunksOnly: {
		...defaultProps,
		data: codeData(diffPatch, 'diff', 'src/report.ts', 11),
		embedId: 'preview-diff-hunks-only',
		projectFileLink: { projectId: 'preview-project', path: 'src/report.ts' }
	},
	/** BEFORE (for owner review): the same Project file without the "Open in Project" button. */
	chatProjectFileBefore: {
		...defaultProps,
		data: codeData(sampleCode, 'tsx', 'web-app/src/App.tsx', 32),
		embedId: 'preview-chat-project-file-before',
		projectFileLink: null,
		hasPreviousEmbed: false,
		hasNextEmbed: false
	},
	/** Chat embed with a Project path in a Project-focused chat: shows "Open in Project". */
	chatProjectFile: {
		...defaultProps,
		data: codeData(sampleCode, 'tsx', 'web-app/src/App.tsx', 32),
		embedId: 'preview-chat-project-file',
		projectFileLink: { projectId: 'preview-project', path: 'web-app/src/App.tsx' },
		hasPreviousEmbed: false,
		hasNextEmbed: false
	}
};

// The dependency and revision tests intercept their own HTTP requests.
export const ready = (() => {
  if (typeof window === 'undefined') return;
  const variant = new URLSearchParams(window.location.search).get('variant');
  if (variant !== 'pythonDependencies' && variant !== 'revisionInProject') return;
  const connect = webSocketService.connect;
  webSocketService.connect = () => Promise.resolve();
  const receiveFrame = (event: Event) => {
    webSocketService.dispatchEvent(new CustomEvent('message', { detail: (event as CustomEvent).detail }));
  };
  if (variant === 'revisionInProject') window.addEventListener('preview-project-file-frame', receiveFrame);
  window.addEventListener('pagehide', () => {
    webSocketService.connect = connect;
    window.removeEventListener('preview-project-file-frame', receiveFrame);
  }, { once: true });
  authStore.set({ isAuthenticated: true, isInitialized: true });
})();
