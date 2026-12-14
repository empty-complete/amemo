// Voice level of the dictation microphone, 0–1, read by the voice ring and by the plain level meter. One
// AnalyserNode on the stream dictation already records; nothing is played back.

export interface VoiceLevel {
  /** Current level, 0–1; cheap enough to call every frame. */
  read: () => number;
  release: () => void;
}

const silent: VoiceLevel = { read: () => 0, release: () => {} };

export function voiceLevel(stream: MediaStream | null): VoiceLevel {
  try {
    if (!stream || typeof stream.getAudioTracks !== "function" || !stream.getAudioTracks().length)
      return silent;
  } catch {
    return silent;
  }
  const Ctx =
    typeof AudioContext !== "undefined"
      ? AudioContext
      : (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return silent;
  try {
    const ctx = new Ctx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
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
      release: () => {
        source.disconnect();
        void ctx.close().catch(() => {});
      },
    };
  } catch {
    return silent;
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
