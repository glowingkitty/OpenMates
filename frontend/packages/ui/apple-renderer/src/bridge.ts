// Bridge from the Apple card renderer to the native app.
//
// Events leave the web view only through the `omCards` WKScriptMessageHandler.
// They carry ids and intents ("open fullscreen", "close", "copy"), never keys.
// The native side validates every event before acting on it.

export interface BridgeEvent {
  type: string;
  [key: string]: unknown;
}

interface WebKitBridge {
  messageHandlers?: { omCards?: { postMessage(message: unknown): void } };
}

export function postBridgeEvent(event: BridgeEvent): void {
  const webkit = (window as unknown as { webkit?: WebKitBridge }).webkit;
  webkit?.messageHandlers?.omCards?.postMessage(event);
}
