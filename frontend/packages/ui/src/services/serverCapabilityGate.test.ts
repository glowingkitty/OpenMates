// figma-visual-proof: not-required. These tests check negotiated transport capabilities.
import { describe, expect, it } from 'vitest';
import { ServerCapabilityGate } from './serverCapabilityGate';

describe('ServerCapabilityGate', () => {
  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it('uses legacy send until both admission and context capabilities arrive', () => {
    const gate = new ServerCapabilityGate();
    expect(gate.supportsImmediateChatAdmission()).toBe(false);
    gate.accept({ capabilities: ['chat_turn_admit_v1'] });
    expect(gate.supportsImmediateChatAdmission()).toBe(false);
    gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1'] });
    expect(gate.supportsImmediateChatAdmission()).toBe(true);
    expect(gate.supportsSelectionDetailsV2()).toBe(false);
    gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1', 'chat_turn_context_selection_details_v2'] });
    expect(gate.supportsSelectionDetailsV2()).toBe(true);
    gate.reset();
    expect(gate.supportsImmediateChatAdmission()).toBe(false);
    expect(gate.supportsSelectionDetailsV2()).toBe(false);
  });

  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it('rejects malformed capability announcements', () => {
    const gate = new ServerCapabilityGate();
    gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1'] });
    gate.accept({ capabilities: ['chat_turn_admit_v1', 3] });
    expect(gate.supportsImmediateChatAdmission()).toBe(false);
  });
});

// contract-test: supporting surface=gui.web assertions=projects.focus.mention-activation,chats.send.immediate-admission
it('accepts single-frame Project activation only on the current capable WebSocket', () => {
  const gate = new ServerCapabilityGate();
  gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1'] });
  expect(gate.supportsProjectActivation()).toBe(false);
  gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1', 'chat_turn_project_activation_v1'] });
  expect(gate.supportsProjectActivation()).toBe(true);
  gate.reset();
  expect(gate.supportsProjectActivation()).toBe(false);
});

// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
it('binds failure signaling to the current admitted-capability connection', () => {
  const gate = new ServerCapabilityGate();
  gate.accept({ capabilities: ['chat_turn_context_failure_v1'] });
  expect(gate.supportsContextFailure()).toBe(false);
  gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1', 'chat_turn_context_failure_v1'] });
  expect(gate.supportsContextFailure()).toBe(true);
  gate.reset();
  expect(gate.supportsContextFailure()).toBe(false);
});

// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
it('offers inline admit context only with selection details v2 on the current connection', () => {
  const gate = new ServerCapabilityGate();
  const base = ['chat_turn_admit_v1', 'chat_turn_context_v1', 'chat_turn_context_selection_details_v2'];
  gate.accept({ capabilities: base });
  expect(gate.supportsInlineAdmitContext()).toBe(false);
  gate.accept({ capabilities: ['chat_turn_admit_v1', 'chat_turn_context_v1', 'chat_turn_admit_inline_context_v1'] });
  expect(gate.supportsInlineAdmitContext()).toBe(false);
  gate.accept({ capabilities: [...base, 'chat_turn_admit_inline_context_v1'] });
  expect(gate.supportsInlineAdmitContext()).toBe(true);
  gate.reset();
  expect(gate.supportsInlineAdmitContext()).toBe(false);
});

// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
it('keeps a draft in the one-frame send only when the server offers it', () => {
  const gate = new ServerCapabilityGate();
  const base = ['chat_turn_admit_v1', 'chat_turn_context_v1'];
  gate.accept({ capabilities: base });
  expect(gate.supportsDraftKeepingAdmission()).toBe(false);
  gate.accept({ capabilities: ['chat_turn_admit_keeps_draft_v1'] });
  expect(gate.supportsDraftKeepingAdmission()).toBe(false);
  gate.accept({ capabilities: [...base, 'chat_turn_admit_keeps_draft_v1'] });
  expect(gate.supportsDraftKeepingAdmission()).toBe(true);
  gate.reset();
  expect(gate.supportsDraftKeepingAdmission()).toBe(false);
});

// contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
it('requires explicit support before attaching unfocused context', () => {
  const gate = new ServerCapabilityGate();
  const base = [
    'chat_turn_admit_v1', 'chat_turn_context_v1', 'chat_turn_context_selection_details_v2',
    'chat_turn_admit_inline_context_v1',
  ];
  gate.accept({ capabilities: base });
  expect(gate.supportsUnfocusedInlineAdmitContext()).toBe(false);
  gate.accept({ capabilities: [...base, 'chat_turn_admit_inline_unfocused_v1'] });
  expect(gate.supportsUnfocusedInlineAdmitContext()).toBe(true);
  gate.reset();
  expect(gate.supportsUnfocusedInlineAdmitContext()).toBe(false);
});
