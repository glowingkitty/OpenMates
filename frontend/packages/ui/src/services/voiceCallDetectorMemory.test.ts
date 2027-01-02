// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capWebAssemblyMemory, DETECTOR_MEMORY_CAP_PAGES } from './voiceCallDetectorMemory';

const fresh = () => ({ Memory: WebAssembly.Memory });

describe('detector WebAssembly memory cap', () => {
  // contract-test: supporting surface=gui.web assertions=video-call.audio.complete-turn-admission
  it('caps the 4 GB shared maximum that onnxruntime asks for, keeping shared and initial', () => {
    const host = fresh();
    capWebAssemblyMemory(host);
    const memory = new host.Memory({ initial: 256, maximum: 65536, shared: true });
    expect(memory).toBeInstanceOf(WebAssembly.Memory);
    expect(memory).toBeInstanceOf(host.Memory);
    expect(memory.buffer.byteLength).toBe(256 * 65536);
    expect(memory.buffer).toBeInstanceOf(SharedArrayBuffer);
    // Growth inside the cap works, growth past it is an ordinary RangeError (a load failure upstream).
    expect(() => memory.grow(DETECTOR_MEMORY_CAP_PAGES - 256)).not.toThrow();
    expect(() => memory.grow(1)).toThrow(RangeError);
  });
  // contract-test: supporting surface=gui.web assertions=video-call.audio.complete-turn-admission
  it('leaves a smaller request, an open maximum and an initial above the cap valid', () => {
    const host = fresh();
    capWebAssemblyMemory(host);
    capWebAssemblyMemory(host);
    expect(() => new host.Memory({ initial: 1, maximum: 10 })).not.toThrow();
    expect(() => new host.Memory({ initial: 1 })).not.toThrow();
    expect(() => new host.Memory({ initial: DETECTOR_MEMORY_CAP_PAGES + 1, maximum: 65536 })).not.toThrow();
  });
  // contract-test: supporting surface=gui.web assertions=video-call.audio.complete-turn-admission
  it('runs Silero under the cap and stays inside it', async () => {
    // Vitest runs in the package folder; the packages' own export maps hide package.json.
    const modules = join(process.cwd(), 'node_modules');
    const ortDirectory = join(modules, 'onnxruntime-web');
    const model = join(modules, '@ricky0123', 'vad-web', 'dist', 'silero_vad_v5.onnx');
    const wasm = join(ortDirectory, 'dist', 'ort-wasm-simd-threaded.wasm');
    const module = join(ortDirectory, 'dist', 'ort-wasm-simd-threaded.mjs');
    expect([model, wasm, module].every(existsSync)).toBe(true);
    // The module has capped the global Memory on import; record what the engine gets.
    const seen: WebAssembly.Memory[] = [];
    const Native = WebAssembly.Memory;
    WebAssembly.Memory = new Proxy(Native, {
      construct(target, args, newTarget) {
        const memory = Reflect.construct(target, args, newTarget === WebAssembly.Memory ? target : newTarget);
        seen.push(memory);
        return memory;
      },
    });
    try {
      const ort = await import('onnxruntime-web/wasm');
      ort.env.wasm.wasmPaths = { wasm: wasm, mjs: `file://${module}` };
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      const session = await ort.InferenceSession.create(readFileSync(model), { executionProviders: ['wasm'] });
      const tone = Float32Array.from({ length: 576 }, (_, index) => 0.3 * Math.sin(index / 5));
      const outputs = await session.run({
        input: new ort.Tensor('float32', tone, [1, 576]),
        state: new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]),
        sr: new ort.Tensor('int64', BigInt64Array.from([16_000n]), [1]),
      });
      const probability = Number(outputs.output.data[0]);
      expect(probability).toBeGreaterThanOrEqual(0);
      expect(probability).toBeLessThanOrEqual(1);
      expect(seen.length).toBeGreaterThan(0);
      const usedPages = Math.max(...seen.map((memory) => memory.buffer.byteLength / 65536));
      console.info(`detector memory after a run: ${usedPages} pages of ${DETECTOR_MEMORY_CAP_PAGES}`);
      expect(usedPages).toBeLessThan(DETECTOR_MEMORY_CAP_PAGES / 2);
      // The engine's memory cannot grow past the cap: a full cap more is a RangeError.
      for (const memory of seen) expect(() => memory.grow(DETECTOR_MEMORY_CAP_PAGES)).toThrow(RangeError);
    } finally {
      WebAssembly.Memory = Native;
    }
  }, 60_000);
});
