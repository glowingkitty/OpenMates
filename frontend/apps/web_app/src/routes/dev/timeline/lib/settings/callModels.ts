/** The models that passed the call tests, as the server lists them (`CALL_MODELS`, fast_voice_settings.py); the first is the default. */
export const CALL_MODELS = ['openai/gpt-6-luna', 'anthropic/claude-haiku-5-5'] as const;

/** The model that talks now: the chosen one, else the default, as the server decides it. */
export const callModel = (chosen: string | null | undefined): string => CALL_MODELS.find((model) => model === chosen) ?? CALL_MODELS[0];
