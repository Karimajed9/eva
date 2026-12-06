const FLOOR = 400;
const LEAD_KEEP_MS = 40;
const LEAD_TRIM_ABOVE_MS = 80;
const TAIL_KEEP_MS = 80;
const TAIL_TRIM_ABOVE_MS = 200;

export interface SilenceEdges {
  leadMs: number;
  tailMs: number;
}

/** Leading and trailing silence. Samples at or below the floor count as silence. */
export function silenceEdges(pcm: Int16Array, sampleRate: number): SilenceEdges {
  const lead = edgeSamples(pcm, 1);
  const tail = edgeSamples(pcm, -1);
  return {
    leadMs: Math.round((lead / sampleRate) * 1000),
    tailMs: Math.round((tail / sampleRate) * 1000),
  };
}

/**
 * Shorten only the edges Kokoro pads onto a segment.
 * Interior samples, including quiet phonemes, stay in place.
 * A measured edge below the threshold is left alone.
 */
export function trimEdgeSilence(wav: Uint8Array): Uint8Array {
  if (wav.byteLength < 44) {
    return wav;
  }
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1 || view.getUint16(34, true) !== 16) {
    return wav;
  }
  const sampleRate = view.getUint32(24, true);
  const dataBytes = view.getUint32(40, true);
  if (sampleRate < 8_000 || dataBytes !== wav.byteLength - 44 || dataBytes % 2 !== 0) {
    return wav;
  }
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, dataBytes / 2);
  const edges = silenceEdges(pcm, sampleRate);
  let start = 0;
  let end = pcm.length;
  if (edges.leadMs > LEAD_TRIM_ABOVE_MS) {
    start = Math.max(0, Math.floor((edges.leadMs - LEAD_KEEP_MS) / 1000 * sampleRate));
  }
  if (edges.tailMs > TAIL_TRIM_ABOVE_MS) {
    end -= Math.max(0, Math.floor((edges.tailMs - TAIL_KEEP_MS) / 1000 * sampleRate));
  }
  if (start === 0 && end === pcm.length) {
    return wav;
  }
  if (end - start < sampleRate / 20) {
    return wav;
  }
  return wavFromPcm(pcm.subarray(start, end), sampleRate);
}

function edgeSamples(pcm: Int16Array, direction: 1 | -1): number {
  const last = direction === 1 ? pcm.length : -1;
  let index = direction === 1 ? 0 : pcm.length - 1;
  let count = 0;
  while (index !== last) {
    const sample = pcm[index] ?? 0;
    if (sample > FLOOR || sample < -FLOOR) {
      break;
    }
    count += 1;
    index += direction;
  }
  return count;
}

function wavFromPcm(pcm: Int16Array, sampleRate: number): Uint8Array {
  const dataBytes = pcm.length * 2;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  writeText(wav, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeText(wav, 8, "WAVE");
  writeText(wav, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(wav, 36, "data");
  view.setUint32(40, dataBytes, true);
  wav.set(new Uint8Array(pcm.buffer, pcm.byteOffset, dataBytes), 44);
  return wav;
}

function writeText(target: Uint8Array, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    target[offset + index] = value.charCodeAt(index);
  }
}
