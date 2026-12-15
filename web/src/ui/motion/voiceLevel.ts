// Voice level of the dictation microphone, 0–1, read by the voice ring and by the plain level meter. One
// AnalyserNode on the stream dictation already records; nothing is played back.

export interface VoiceLevel {
  /** Current level, 0–1; cheap enough to call every frame. */
  read: () => number;
  /** Voice energy in a few bands, low to high, each 0–1 (the frequency data of the same analyser). */
  bands: () => Float32Array;
  release: () => void;
}

export const BANDS = 8;
const quiet = new Float32Array(BANDS);
export const SILENT: VoiceLevel = { read: () => 0, bands: () => quiet, release: () => {} };

/** A level that never changes (still screenshots): the same value in every band. */
export function fixedLevel(value: number): VoiceLevel {
  const bands = new Float32Array(BANDS).fill(value);
  return { read: () => value, bands: () => bands, release: () => {} };
}

export function voiceLevel(stream: MediaStream | null): VoiceLevel {
  try {
    if (!stream || typeof stream.getAudioTracks !== "function" || !stream.getAudioTracks().length)
      return SILENT;
  } catch {
    return SILENT;
  }
  const Ctx =
    typeof AudioContext !== "undefined"
      ? AudioContext
      : (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return SILENT;
  try {
    const ctx = new Ctx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.6;
    source.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const freq = new Uint8Array(analyser.frequencyBinCount);
    const bands = new Float32Array(BANDS);
    // speech lives roughly in 80 Hz – 4 kHz: bands split that range on a log scale
    const nyquist = ctx.sampleRate / 2;
    const edges = Array.from({ length: BANDS + 1 }, (_, i) =>
      Math.min(freq.length, Math.round(((80 * (4000 / 80) ** (i / BANDS)) / nyquist) * freq.length)),
    );
    let last = 0;
    let at = 0;
    return {
      read: () => {
        const now = performance.now();
        if (now - at < 12) return last;
        at = now;
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        const rms = Math.sqrt(sum / buf.length);
        // speech RMS sits around 0.02–0.2: a soft curve so a normal voice reaches the middle
        last = Math.min(1, Math.sqrt(rms * 6));
        return last;
      },
      bands: () => {
        analyser.getByteFrequencyData(freq);
        for (let b = 0; b < BANDS; b++) {
          const from = edges[b] ?? 0;
          const to = Math.max(from + 1, edges[b + 1] ?? from + 1);
          let sum = 0;
          for (let i = from; i < to; i++) sum += freq[i] ?? 0;
          bands[b] = Math.min(1, sum / (to - from) / 200);
        }
        return bands;
      },
      release: () => {
        source.disconnect();
        void ctx.close().catch(() => {});
      },
    };
  } catch {
    return SILENT;
  }
}

/** Speaking when the level stays above the gate; back to listening after `hold` ms of quiet. */
export function speakingGate(threshold = 0.22, hold = 450) {
  let speaking = false;
  let quietSince = 0;
  return (level: number, now: number) => {
    if (level >= threshold) {
      speaking = true;
      quietSince = 0;
    } else if (speaking) {
      if (!quietSince) quietSince = now;
      else if (now - quietSince > hold) speaking = false;
    }
    return speaking;
  };
}
