/** Focused parsed-message states for the read-only renderer. */
import { encode } from '@toon-format/toon';
import { embedStore } from '../services/embedStore';
import { chatSyncService } from '../services/chatSyncService';
import { eventContent } from './embeds/calendar/CalendarEventEmbedPreview.preview';
const defaultProps = {
  role: 'user' as const,
  content: 'A saved message.',
  chatId: '',
};

const markdownLookingFirstText = 'Synthetic storage reference. STORAGE_CAPACITY_SCENARIO:round';
const codeEmbed = {
  type: 'embed',
  attrs: {
    id: 'd1acb994-29fd-48d8-9920-c6a8e990d6d3',
    type: 'code-code',
    status: 'finished',
    // GroupRenderer resolves inline code only for preview references. This
    // static form avoids the editor's auto-upgrade path used by preview:code:.
    contentRef: 'preview:read-only-code',
    language: 'js',
    code: 'const saved = 1;',
    filename: 'saved.js',
  },
};

const skillExecution = (id: string, status: 'error' | 'finished') => {
  // Static records model decrypted persisted output, including a stale finished
  // transport status. The TOON execution status must win after initial load/reload.
  embedStore.registerStaticEmbed({
    embedId: id, type: 'app-skill-use', appId: 'fitness', skillId: 'search_classes',
    content: encode({ app_id: 'fitness', skill_id: 'search_classes', status,
      error: status === 'error' ? 'The request timed out. Please try again.' : null,
      query: id === 'failed-fitness' ? 'Evening classes' : 'Morning classes',
      provider: 'ExampleFitness', result_count: 0, embed_ids: [],
    }),
  });
  return { type: 'embed', attrs: {
    id, type: 'app-skill-use', status: 'finished', contentRef: `embed:${id}`,
    app_id: 'fitness', skill_id: 'search_classes',
  } };
};
const failedFitness = skillExecution('failed-fitness', 'error');
const successfulFitness = skillExecution('successful-fitness', 'finished');

const svgSource = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120"><rect width="240" height="120" fill="steelblue"/><text x="20" y="65" fill="white">SVG image</text></svg>';
function seedSvgCode(code: string) {
  embedStore.registerStaticEmbed({ embedId: 'saved-svg-code', type: 'code-code',
    content: encode({ code, language: 'xml', filename: 'drawing.svg' }),
  });
  if (typeof document !== 'undefined') chatSyncService.dispatchEvent(new CustomEvent('embedUpdated', {
    detail: { embed_id: 'saved-svg-code', status: 'finished' },
  }));
}
seedSvgCode(svgSource);
const calendarEventId = '904f0053-d60a-435d-a122-f1b7f6311bca';
embedStore.registerStaticEmbed({ embedId: calendarEventId, type: 'calendar_event', appId: 'calendar', skillId: 'event',
  content: encode({ ...eventContent, app_id: 'calendar', skill_id: 'event',
    context_events: [{ title: 'Planning day', start: '2027-01-30' }] }),
});
const deferredEventId = 'preview-deferred-reply-event';
function seedDeferredEvent() {
  embedStore.registerStaticEmbed({ embedId: deferredEventId, type: 'event', appId: 'events', skillId: 'event',
    content: encode({ type: 'event_result', title: 'Community AI Hack',
      date_start: '2026-11-14T09:00:00Z', timezone: 'UTC', organizer_name: 'Community Builders',
      rsvp_count: 42, image_url: '/favicon.png' }),
  });
  chatSyncService.dispatchEvent(new CustomEvent('embedUpdated', {
    detail: { embed_id: deferredEventId, status: 'finished' },
  }));
}
if (typeof document !== 'undefined') {
  document.addEventListener('preview:hydrate-reply-event', seedDeferredEvent);
  document.addEventListener('preview:update-svg-code', () => seedSvgCode(svgSource.replace(/240/g, '320')));
  document.addEventListener('preview:svg-to-html', () => seedSvgCode(`<html><body>${svgSource}</body></html>`));
}

const repairEmailId = 'c0d897df-d8af-41cb-9f22-9312716df81c';
embedStore.registerStaticEmbed({
  embedId: repairEmailId, type: 'mail', appId: 'mail', skillId: 'email',
  content: encode({
    type: 'mail', app_id: 'mail', skill_id: 'email',
    receiver: 'repairs@example.test', subject: 'Kitchen tap repair',
    content: 'Hello, could you let me know when you are available to repair a leaking kitchen tap? I would also appreciate a rough estimate for the visit.',
  }),
});
function referenceFence(type: string, id: string) {
  return ['```json', JSON.stringify({ type, embed_id: id }), '```'];
}
const repairEmailFence = referenceFence('mail', repairEmailId);
const listDiffId = 'c0d897df-d8af-41cb-9f22-9312716df81d';
embedStore.registerStaticEmbed({
  embedId: listDiffId, type: 'code', appId: 'code', skillId: 'code',
  content: encode({
    type: 'code', app_id: 'code', skill_id: 'code', language: 'diff', filename: 'valve.ts',
    code: '@@ -1 +1 @@\n-const open = true;\n+const open = false;',
  }),
});
const listEventRef = 'repair-workshop-6c2ab1';
const listMapEventId = 'c0d897df-d8af-41cb-9f22-9312716df81e';
embedStore.registerStaticEmbed({
  embedId: listMapEventId, type: 'event', appId: 'events',
  content: encode({
    app_id: 'events', title: 'Repair workshop', url: 'https://events.example.test/repair-workshop',
    date_start: '2027-01-30T09:00:00Z',
    venue: { name: 'Community centre', city: 'Berlin', lat: 52.52, lon: 13.405 },
  }),
});
embedStore.registerEmbedRef(listEventRef, listMapEventId, 'events');

function stepWithEmbed(number: number, before: string, fence: string[], after: string) {
  return [`${number}. **${before}**`, '',
    ...fence.map(line => `   ${line}`), '', `   **${after}**`].join('\n');
}
const reminderLine = 'Set a [reminder](/#settings/apps/reminder) to follow up.';
const secondRepairStep = 'Check whether the tap needs a new washer.';

export default defaultProps;

export const variants = {
  emailBeforeList: {
    ...defaultProps, role: 'assistant' as const,
    content: [...repairEmailFence, '', '***', '', '**Next steps**', `1. ${reminderLine}`, `2. ${secondRepairStep}`].join('\n'),
  },
  emailInsideList: {
    ...defaultProps, role: 'assistant' as const,
    content: [
      `1. **Draft the email.** ${reminderLine} Ask @project:6b0c2f4e-3a91-4d2b-9c57-1f8e2a7d4c10:read before sending.`,
      '',
      ...repairEmailFence.map(line => `   ${line}`),
      '',
      '   **Review it before sending.**',
      `2. ${secondRepairStep}`,
    ].join('\n'),
  },
  otherEmbedsInsideList: {
    ...defaultProps, role: 'assistant' as const,
    content: [
      stepWithEmbed(3, 'Read the code.', ['```ts', 'const tap = "closed";', '```'], 'Then run the check.'),
      stepWithEmbed(4, 'Read the diff.', referenceFence('code', listDiffId), 'Then review the change.'),
      stepWithEmbed(5, 'Check the event.', referenceFence('calendar_event', calendarEventId), 'Then make time for it.'),
      stepWithEmbed(6, 'Open the map.', ['```embeds_map_view', 'title: Repair workshop map', `embeds: ${listEventRef}`, '```'], 'Then plan your route.'),
    ].join('\n'),
  },
  compactPIIHidden: {
    ...defaultProps,
    chatId: 'preview-compact-pii',
    content: 'Literal [ADDRESS_1]. Home [ADDRESS_1_0000000000000001], work [ADDRESS_1_0000000000000002], home again [ADDRESS_1_0000000000000001]. Custom [MY_HOME]. Legacy [EMAIL_1_test].',
    piiMappings: [
      { type: 'ADDRESS', original: 'Maple Avenue', placeholder: '[ADDRESS_1_0000000000000001]' },
      { type: 'ADDRESS', original: 'Birch Lane', placeholder: '[ADDRESS_1_0000000000000002]' },
      { type: 'ADDRESS', original: 'Private Cottage', placeholder: '[MY_HOME]' },
      { type: 'EMAIL', original: 'owner@example.test', placeholder: '[EMAIL_1_test]' },
    ],
    piiRevealed: false,
  },
  compactPIIRevealed: {
    ...defaultProps,
    chatId: 'preview-compact-pii',
    content: 'Literal [ADDRESS_1]. Home [ADDRESS_1_0000000000000001], work [ADDRESS_1_0000000000000002], home again [ADDRESS_1_0000000000000001]. Custom [MY_HOME]. Legacy [EMAIL_1_test].',
    piiMappings: [
      { type: 'ADDRESS', original: 'Maple Avenue', placeholder: '[ADDRESS_1_0000000000000001]' },
      { type: 'ADDRESS', original: 'Birch Lane', placeholder: '[ADDRESS_1_0000000000000002]' },
      { type: 'ADDRESS', original: 'Private Cottage', placeholder: '[MY_HOME]' },
      { type: 'EMAIL', original: 'owner@example.test', placeholder: '[EMAIL_1_test]' },
    ],
    piiRevealed: true,
  },
  voiceDeliveryCues: {
    ...defaultProps,
    role: 'assistant' as const,
    content: '<!-- voice:curious -->Read [the guide](https://example.org/guide). <!-- voice:short pause -->Then continue.\n\nThe literal `<!-- voice:excited -->` stays in this example.',
  },
  pendingVoiceDeliveryCue: {
    ...defaultProps,
    role: 'assistant' as const,
    content: 'A useful spoken answer. <!-- voice:cur',
  },
  calendarEventReply: {
    ...defaultProps,
    role: 'assistant' as const,
    content: 'FOSDEM takes place on January 30–31.\n\n```json\n' + JSON.stringify({
      type: 'calendar_event', embed_id: calendarEventId,
    }) + '\n```',
  },
  deferredEventReply: {
    ...defaultProps,
    content: 'Can I bring my existing project?\n\n```json\n' + JSON.stringify({
      type: 'events-event', embed_id: deferredEventId, reference_only: true, app_id: 'events', skill_id: 'event',
    }) + '\n```',
  },
  svgFenced: {
    ...defaultProps,
    role: 'assistant' as const,
    content: `Here is the modified SVG.\n\n\`\`\`xml:drawing.svg\n${svgSource.replace(' xmlns="http://www.w3.org/2000/svg"', '')}\n\`\`\`\n\nThe source is preserved.`,
  },
  svgSavedCode: {
    ...defaultProps,
    role: 'assistant' as const,
    content: '```json\n{"type":"code","embed_id":"saved-svg-code"}\n```',
  },
  svgUnlabelled: {
    ...defaultProps,
    role: 'assistant' as const,
    content: `\`\`\`\n${svgSource}\n\`\`\``,
  },
  failedSkillExecution: {
    ...defaultProps,
    role: 'assistant' as const,
    content: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'The class search could not complete.' }] },
      { type: 'paragraph', content: [failedFitness] },
    ] },
  },
  groupedFailedSkillExecution: {
    ...defaultProps,
    role: 'assistant' as const,
    content: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'One search failed; the other completed.' }] },
      { type: 'paragraph', content: [{ type: 'embed', attrs: {
        id: 'fitness-execution-group', type: 'app-skill-use-group', status: 'finished', contentRef: '',
        groupedItems: [failedFitness.attrs, successfulFitness.attrs], groupCount: 2,
      } }] },
    ] },
  },
  // A sent message that names a Project (read access) and a focus mode.
  projectMention: {
    ...defaultProps,
    content: '@project:6b0c2f4e-3a91-4d2b-9c57-1f8e2a7d4c10:read @focus:code:write_specification Add a harvest log to the garden planner.',
  },
  multilineUser: {
    ...defaultProps,
    content: 'Find **social posts** about rainy-day cafes.\nKeep the source link on its own line.\n\n\nInclude a short summary after the gap.',
  },
  multilineUserCode: {
    ...defaultProps,
    content: 'Before **saved code**.\n\n````svelte\nlet count = $state(0);\n\n```text\nnested\n\ncode\n```\n````\n\nAfter the code.',
  },
  multilineUserStructured: {
    ...defaultProps,
    content: '1. **First**\n\n   Still first with *emphasis*.\n\n1. Second\n\n- **Bullet first**\n\n- Bullet second\n\n> **Quote first**\n>\n> Quote second.',
  },
  parsedCode: {
    ...defaultProps,
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: markdownLookingFirstText }] },
        { type: 'paragraph', content: [codeEmbed] },
      ],
    },
  },
  parsedParagraphs: {
    ...defaultProps,
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: markdownLookingFirstText }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Later saved paragraph.' }] },
      ],
    },
  },
  parsedInline: {
    ...defaultProps,
    content: {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: markdownLookingFirstText },
          { type: 'text', text: ' with inline saved content.' },
        ],
      }],
    },
  },
  parsedMarkedSingle: {
    ...defaultProps,
    content: {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{
          type: 'text',
          text: markdownLookingFirstText,
          marks: [{ type: 'bold' }],
        }],
      }],
    },
  },
  legacySingleMarkdown: {
    ...defaultProps,
    content: {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'text', text: '**Legacy saved markdown**' }],
      }],
    },
  },
};
