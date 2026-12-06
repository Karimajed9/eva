import { describe, expect, it } from "vitest";
import { silenceEdges, trimEdgeSilence } from "./speech-silence";

function wav(pcm: Int16Array, sampleRate = 24_000): Uint8Array {
  const dataBytes = pcm.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0);
  view.setUint32(4, 36 + dataBytes, true);
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([100, 97, 116, 97], 36);
  view.setUint32(40, dataBytes, true);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, dataBytes), 44);
  return bytes;
}

describe("edge silence", () => {
  it("keeps a short edge and trims only a long Kokoro pad", () => {
    const rate = 24_000;
    const lead = Math.floor(rate * 0.1);
    const tone = Math.floor(rate * 0.2);
    const tail = Math.floor(rate * 0.25);
    const pcm = new Int16Array(lead + tone + tail);
    pcm.fill(0);
    pcm.fill(8_000, lead, lead + tone);
    const edges = silenceEdges(pcm, rate);
    expect(edges.leadMs).toBe(100);
    expect(edges.tailMs).toBe(250);
    const trimmed = trimEdgeSilence(wav(pcm, rate));
    const body = new Int16Array(trimmed.buffer, trimmed.byteOffset + 44, (trimmed.byteLength - 44) / 2);
    const after = silenceEdges(body, rate);
    expect(after.leadMs).toBe(40);
    expect(after.tailMs).toBe(80);
    expect(body.some((sample) => sample === 8_000)).toBe(true);
  });

  it("leaves a modest sentence pause in place", () => {
    const rate = 24_000;
    const pcm = new Int16Array(rate);
    pcm.fill(0);
    pcm.fill(8_000, Math.floor(rate * 0.05), pcm.length - Math.floor(rate * 0.14));
    const original = wav(pcm, rate);
    expect(trimEdgeSilence(original)).toBe(original);
  });
});