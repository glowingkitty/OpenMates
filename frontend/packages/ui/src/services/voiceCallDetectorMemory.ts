/**
 * Caps the WebAssembly memory that onnxruntime-web asks for inside the detector worker.
 *
 * onnxruntime-web 1.30 (`ort-wasm-simd-threaded.mjs`) creates its heap with
 * `new WebAssembly.Memory({ initial: 256, maximum: 65536, shared: true })`. A shared memory
 * reserves its whole maximum (4 GB) up front; iOS Safari refuses that with "RangeError: Out of
 * memory", and the detector never loads. The module accepts an imported memory with a smaller
 * maximum, so the worker asks for no more than it can use. Silero v5 is about 2 MB of weights;
 * 2048 pages (128 MB) leave headroom for the runtime and one 512 sample frame at a time.
 *
 * A growth past the cap makes `Memory.grow` throw, so onnxruntime fails as an ordinary load
 * failure and the existing fallback (voiceCallDetector.ts `fail`) takes over.
 *
 * Imported for its effect, first, by voiceCallDetector.worker.ts; it touches this worker only.
 */

/** 64 KiB per WebAssembly page. */
export const DETECTOR_MEMORY_CAP_PAGES = 2048;

interface MemoryHost {
  Memory: typeof WebAssembly.Memory;
}

/** Wraps `host.Memory` once; a second call returns the same wrapper. Tests pass their own host. */
export function capWebAssemblyMemory(host: MemoryHost = WebAssembly, capPages = DETECTOR_MEMORY_CAP_PAGES): void {
  const current = host.Memory as typeof WebAssembly.Memory & { __detectorCapped?: boolean };
  if (current.__detectorCapped) return;
  const capped = new Proxy(current, {
    construct(target, args: [WebAssembly.MemoryDescriptor, ...unknown[]], newTarget) {
      const [descriptor, ...rest] = args;
      const initial = Number(descriptor?.initial ?? 0);
      // Never below the initial size: that would be an invalid descriptor, not a cap.
      const limit = Math.max(capPages, initial);
      const maximum = Math.min(Number(descriptor?.maximum ?? limit), limit);
      // Reflect.construct keeps shared, initial and the prototype chain: instanceof still holds.
      return Reflect.construct(target, [{ ...descriptor, maximum }, ...rest], newTarget === capped ? target : newTarget);
    },
    get(target, property, receiver) {
      return property === '__detectorCapped' ? true : Reflect.get(target, property, receiver);
    },
  });
  host.Memory = capped;
}

capWebAssemblyMemory();
