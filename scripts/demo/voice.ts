import {required} from './environment.ts';

const CHANNELS = 1;
const LEAD_MS = 300;
const LOUDEST_DB = -4;
const PITCH_HZ = 140;
const QUIETEST_DB = -26;
const RATE = 48000;
const SOUNDING = 0.625;

const sentence = required('DEMO_SENTENCE');
const wordMs = Number(required('DEMO_DELTA_MS'));
const path = process.argv[2];
if (!path) throw new Error('usage: bun scripts/demo/voice.ts <file.wav>');

let seed = 20261216;
function random(): number {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
}

const words = sentence.split(' ');
const samples = new Int16Array(Math.round(((LEAD_MS + words.length * wordMs) * RATE) / 1000));

words.forEach((word, index) => {
    const start = Math.round(((LEAD_MS + index * wordMs) * RATE) / 1000);
    const length = Math.round((wordMs * SOUNDING * RATE) / 1000);
    const syllables = Math.max(1, Math.round(word.length / 4));
    const peak = 10 ** ((QUIETEST_DB + random() * (LOUDEST_DB - QUIETEST_DB)) / 20);
    for (let offset = 0; offset < length; offset++) {
        const arch = Math.sin(Math.PI * (((offset / length) * syllables) % 1));
        const phase = (2 * Math.PI * PITCH_HZ * (start + offset)) / RATE;
        const voiced = 0.6 * Math.sin(phase) + 0.3 * Math.sin(2 * phase) + 0.1 * (random() * 2 - 1);
        samples[start + offset] = Math.round(peak * arch * voiced * 32767);
    }
});

const header = new DataView(new ArrayBuffer(44));
const text = (at: number, value: string) =>
    [...value].forEach((character, index) => header.setUint8(at + index, character.charCodeAt(0)));
text(0, 'RIFF');
header.setUint32(4, 36 + samples.byteLength, true);
text(8, 'WAVE');
text(12, 'fmt ');
header.setUint32(16, 16, true);
header.setUint16(20, 1, true);
header.setUint16(22, CHANNELS, true);
header.setUint32(24, RATE, true);
header.setUint32(28, RATE * CHANNELS * 2, true);
header.setUint16(32, CHANNELS * 2, true);
header.setUint16(34, 16, true);
text(36, 'data');
header.setUint32(40, samples.byteLength, true);

await Bun.write(path, new Blob([header, samples]));
