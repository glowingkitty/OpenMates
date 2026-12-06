// Replaces src/services/voiceCallDetector.ts inside the Apple card renderer.
// Voice calls are native in the Apple app; the renderer never runs a voice
// detector, so it does not ship the ONNX runtime or the VAD model.
export interface DetectorReply {
  type: 'ready' | 'result' | 'error';
  epoch?: number;
  probabilities?: number[];
}

export function createVoiceCallDetector(): Promise<never> {
  return Promise.reject(new Error('voice detection is native in the Apple app'));
}
