/** Capabilities belong to one authenticated WebSocket connection. */
export class ServerCapabilityGate {
  private capabilities: ReadonlySet<string> | null = null;

  reset(): void {
    this.capabilities = null;
  }

  accept(payload: unknown): void {
    const value = payload as { capabilities?: unknown } | null;
    if (!value || !Array.isArray(value.capabilities) ||
      value.capabilities.some((capability) => typeof capability !== 'string')) {
      this.capabilities = null;
      return;
    }
    this.capabilities = new Set(value.capabilities);
  }

  supportsPersonalOpenedChatStartup(): boolean {
    return this.capabilities?.has('chat_startup_opened_v1') === true;
  }

  supportsImmediateChatAdmission(): boolean {
    return this.capabilities?.has('chat_turn_admit_v1') === true
      && this.capabilities.has('chat_turn_context_v1');
  }

  supportsSelectionDetailsV2(): boolean {
    return this.supportsImmediateChatAdmission()
      && this.capabilities?.has('chat_turn_context_selection_details_v2') === true;
  }

  supportsProjectActivation(): boolean {
    return this.supportsImmediateChatAdmission()
      && this.capabilities?.has('chat_turn_project_activation_v1') === true;
  }

  /** A focused turn's context may travel inside `chat_turn_admit`. */
  supportsInlineAdmitContext(): boolean {
    return this.supportsSelectionDetailsV2()
      && this.capabilities?.has('chat_turn_admit_inline_context_v1') === true;
  }

  supportsUnfocusedInlineAdmitContext(): boolean {
    return this.supportsInlineAdmitContext()
      && this.capabilities?.has('chat_turn_admit_inline_unfocused_v1') === true;
  }

  /** The one-frame send may say that the composer draft stays (`preserve_draft`). */
  supportsDraftKeepingAdmission(): boolean {
    return this.supportsImmediateChatAdmission()
      && this.capabilities?.has('chat_turn_admit_keeps_draft_v1') === true;
  }

  supportsContextFailure(): boolean {
    return this.supportsImmediateChatAdmission()
      && this.capabilities?.has('chat_turn_context_failure_v1') === true;
  }
}

export class PendingAdmissionCompatibilityError extends Error {
  constructor() {
    super('Pending chat admission needs a compatible server connection for exact-ID retry.');
  }
}
