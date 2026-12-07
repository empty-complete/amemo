export const recordingSeconds = 180;
const rate = 16000;

/** decodeAudioData resamples the browser's own recording to the OfflineAudioContext rate. */
export async function pcmWav(recording: Blob): Promise<Blob> {
  const context = new OfflineAudioContext(1, 1, rate);
  const audio = await context.decodeAudioData(await recording.arrayBuffer());
  const frames = Math.min(audio.length, rate * recordingSeconds);
  const bytes = new ArrayBuffer(44 + 2 * frames);
  const view = new DataView(bytes);
  const signature = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  signature(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  signature(8, "WAVE");
  signature(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  signature(36, "data");
  view.setUint32(40, frames * 2, true);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  for (let i = 0; i < frames; i++) {
    let sample = 0;
    for (const channel of channels) sample += (channel[i] ?? 0) / channels.length;
    view.setInt16(
      44 + 2 * i,
      Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767)),
      true,
    );
  }
  return new Blob([bytes], { type: "audio/wav" });
}
