/**
 * Records the iMessage escalation and self-prompt sends the worker would make.
 * Nothing is posted to `/notify`, BlueBubbles, or a real chat.
 */
export type MockNotify = {
  readonly text: string;
  readonly urgent: boolean;
  readonly source: "self-prompt";
};

export type MockSelfPrompt = {
  readonly threadId: string;
  readonly messageId: string;
  readonly text: string;
};

export type MockReply = {
  readonly text: string;
};

export type MockImessageTransport = {
  readonly notifies: MockNotify[];
  readonly selfPrompts: MockSelfPrompt[];
  readonly replies: MockReply[];
  notify(text: string, urgent: boolean): void;
  sendSelfPrompt(threadId: string, messageId: string, text: string): void;
  receiveReply(text: string): void;
};

export function createMockImessageTransport(): MockImessageTransport {
  const notifies: MockNotify[] = [];
  const selfPrompts: MockSelfPrompt[] = [];
  const replies: MockReply[] = [];
  return {
    notifies,
    selfPrompts,
    replies,
    notify(text, urgent) {
      notifies.push({ text: text.trim().slice(0, 480), urgent, source: "self-prompt" });
    },
    sendSelfPrompt(threadId, messageId, text) {
      selfPrompts.push({ threadId, messageId, text });
    },
    receiveReply(text) {
      replies.push({ text });
    },
  };
}

const ID_OR_PATH = /(?:mcp:|thread[-_ ]?id|\/Users\/|\/home\/|self-prompt:)/i;

export function notifyLooksPlain(text: string): boolean {
  return text.trim().length > 0 && text.length <= 480 && !ID_OR_PATH.test(text);
}
