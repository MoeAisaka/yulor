/** Admission for DingTalk group Whisper fallback. All inspection stays in the bounded download buffer. */
export const GROUP_AUDIO_MAX_MS = 180_000;

export function groupAudioDurationMs(content: Record<string, unknown> | null): number | undefined {
    if (!content) return;
    const positive = (value: unknown) => {
        const n = typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value;
        return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
    };
    // DingTalk robot content.duration is in milliseconds. Never guess units from magnitude.
    return Math.max(positive(content.duration), positive(content.durationMs), positive(content.durationSec) * 1000) || undefined;
}

// RFC 4867 single-channel storage. Each frame covers 20 ms, including silence/no-data frames.
// Entries are total bytes including the frame header. Reserved modes have no defined length.
const amrNB = [13, 14, 16, 18, 20, 21, 27, 32, 6, 7, 6, 6, 0, 0, 0, 1];
const amrWB = [18, 24, 33, 37, 41, 47, 51, 59, 61, 6, 0, 0, 0, 0, 1, 1];
function amrMs(data: Buffer, offset: number, sizes: number[]) {
    let ms = 0;
    while (offset < data.length) {
        const size = sizes[(data[offset] >> 3) & 15];
        if (!size || offset + size > data.length) return;
        offset += size;
        ms += 20;
        if (ms > GROUP_AUDIO_MAX_MS) break;
    }
    return ms || undefined;
}

function wavMs(data: Buffer) {
    let bytesPerSecond = 0;
    let audioBytes = 0;
    for (let offset = 12; offset + 8 <= data.length;) {
        const tag = data.toString('latin1', offset, offset + 4);
        const size = data.readUInt32LE(offset + 4);
        offset += 8;
        if (offset + size > data.length) return;
        if (tag === 'fmt ' && size >= 16) {
            bytesPerSecond = data.readUInt32LE(offset + 8);
        } else if (tag === 'data') audioBytes += size;
        offset += size + (size & 1);
    }
    return bytesPerSecond && audioBytes ? audioBytes * 1000 / bytesPerSecond : undefined;
}

// Count granules only on complete pages of one logical stream. Opus uses 48 kHz regardless
// of the recording rate (RFC 7845), Vorbis stores its sample rate in the identification header.
function oggMs(data: Buffer) {
    let rate = 0;
    let skip = 0;
    let samples = 0;
    for (let offset = 0; offset < data.length;) {
        if (offset + 27 > data.length || data.toString('latin1', offset, offset + 4) !== 'OggS'
            || data.readUInt32LE(offset + 14) !== data.readUInt32LE(14)) return;
        const body = offset + 27 + data[offset + 26];
        if (body > data.length) return;
        let end = body;
        for (let i = offset + 27; i < body; i++) end += data[i];
        if (end > data.length) return;
        if (offset === 0) {
            if (body + 14 > end) return;
            if (data.toString('latin1', body, body + 8) === 'OpusHead') {
                rate = 48_000;
                skip = data.readUInt16LE(body + 10);
            } else if (data.toString('latin1', body, body + 7) === '\x01vorbis') {
                rate = data.readUInt32LE(body + 12);
            }
            if (!rate) return;
        }
        samples = Math.max(samples, Number(data.readBigInt64LE(offset + 6)));
        offset = end;
    }
    return samples > skip ? (samples - skip) * 1000 / rate : undefined;
}

export function groupAudioContainerMs(bytes: Uint8Array): number | undefined {
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const header = data.toString('latin1', 0, 12);
    if (header.startsWith('#!AMR\n')) return amrMs(data, 6, amrNB);
    if (header.startsWith('#!AMR-WB\n')) return amrMs(data, 9, amrWB);
    if (header.startsWith('RIFF') && header.slice(8) === 'WAVE') return wavMs(data);
    if (header.startsWith('OggS')) return oggMs(data);
}
