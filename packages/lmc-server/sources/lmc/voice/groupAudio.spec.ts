import { describe, expect, it } from 'vitest';
import { groupAudioContainerMs, groupAudioDurationMs } from './groupAudio';

describe('group audio duration before transcription', () => {
    it('keeps milliseconds, accepts explicit seconds and ignores invalid values', () => {
        expect(groupAudioDurationMs({ duration: '4000' })).toBe(4000);
        expect(groupAudioDurationMs({ durationMs: 1200, durationSec: 181 })).toBe(181_000);
        expect(groupAudioDurationMs({ duration: -1, durationMs: true, durationSec: Infinity })).toBeUndefined();
    });

    it('reads a padded WAV chunk and checks its declared data boundary', () => {
        const bytes = Buffer.alloc(54 + 8000);
        bytes.write('RIFF');
        bytes.writeUInt32LE(bytes.length - 8, 4);
        bytes.write('WAVEJUNK', 8);
        bytes.writeUInt32LE(1, 16);
        bytes.write('fmt ', 22);
        bytes.writeUInt32LE(16, 26);
        bytes.writeUInt16LE(1, 30);
        bytes.writeUInt16LE(1, 32);
        bytes.writeUInt32LE(8000, 34);
        bytes.writeUInt32LE(8000, 38);
        bytes.writeUInt16LE(1, 42);
        bytes.writeUInt16LE(8, 44);
        bytes.write('data', 46);
        bytes.writeUInt32LE(8000, 50);
        expect(groupAudioContainerMs(bytes)).toBe(1000);
        expect(groupAudioContainerMs(bytes.subarray(0, -1))).toBeUndefined();
    });

    it('uses Opus granules after pre-skip even on small variable-bitrate pages', () => {
        const page = (length: number, granule: number) => {
            const data = Buffer.alloc(28 + length);
            data.write('OggS');
            data.writeBigInt64LE(BigInt(granule), 6);
            data[26] = 1;
            data[27] = length;
            return data;
        };
        const id = page(19, 0);
        id.write('OpusHead', 28);
        id.writeUInt16LE(312, 38);
        id.writeUInt32LE(16000, 40);
        const audio = Buffer.concat([id, page(4, 312 + 48_000 * 181)]);
        expect(groupAudioContainerMs(audio)).toBe(181_000);
        expect(groupAudioContainerMs(audio.subarray(0, -1))).toBeUndefined();
        expect(groupAudioContainerMs(audio.subarray(0, 27))).toBeUndefined();
    });

    it('counts wideband silence frames and rejects reserved or truncated frames', () => {
        const wb = Buffer.from('#!AMR-WB\n');
        expect(groupAudioContainerMs(Buffer.concat([wb, Buffer.alloc(9001, 15 << 3)]))).toBe(180_020);
        expect(groupAudioContainerMs(Buffer.concat([wb, Buffer.from([12 << 3])]))).toBeUndefined();
        expect(groupAudioContainerMs(Buffer.concat([wb, Buffer.alloc(17)]))).toBeUndefined();
    });
});
