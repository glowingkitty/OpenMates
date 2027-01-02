/**
 * Answers of an agent on the person's own computer, known by their message id alone: that holds also
 * right after a reload, before anything else about the chat is read.
 */
export const isAgentAnswer = (messageId: string | undefined): boolean => !!messageId?.startsWith('local-agent-');
