/**
 * Microphone capture without React, so the rule that matters can be tested: every
 * exit path (stop, limit, error, cancel/unmount) releases the MediaStream tracks
 * at once, including when permission is granted after the caller already left.
 */

export const VOICE_MAX_RECORD_MS = 120_000;
export const VOICE_MAX_RECORD_BYTES = 10 * 1024 * 1024;

export type VoiceFailure = 'permission' | 'unavailable' | 'too_large' | 'empty' | 'failed';

export type VoiceRecordingResult =
    | { kind: 'audio'; blob: Blob }
    | { kind: 'cancelled' }
    | { kind: 'error'; reason: VoiceFailure };

/** Opus in WebM where supported; iOS Safari only records MP4. */
export function pickRecorderMimeType(isSupported: (type: string) => boolean): string | undefined {
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((type) => isSupported(type));
}

export interface VoiceRecorderEnv {
    getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
    Recorder: {
        new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorder;
        isTypeSupported(type: string): boolean;
    };
}

export interface VoiceRecording {
    result: Promise<VoiceRecordingResult>;
    /** Finish and keep the audio. Before the microphone opens this cancels. */
    stop(): void;
    /** Discard everything. Safe to call more than once. */
    cancel(): void;
}

export function startVoiceRecording(
    env: VoiceRecorderEnv,
    options: { onStart?: () => void; maxMs?: number; maxBytes?: number } = {},
): VoiceRecording {
    const maxBytes = options.maxBytes ?? VOICE_MAX_RECORD_BYTES;
    const chunks: Blob[] = [];
    let bytes = 0;
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let discarded = false;
    let failure: VoiceFailure | null = null;
    let resolve!: (result: VoiceRecordingResult) => void;
    const result = new Promise<VoiceRecordingResult>((done) => { resolve = done; });

    const release = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        stream?.getTracks().forEach((track) => track.stop());
        stream = null;
    };
    const settle = (value: VoiceRecordingResult) => {
        if (settled) return;
        settled = true;
        release();
        resolve(value);
    };
    const stopRecorder = () => {
        // The final chunk and the `stop` event are already queued when this returns,
        // so the tracks can be released without losing audio.
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        release();
    };
    const fail = (reason: VoiceFailure) => {
        failure = reason;
        try {
            stopRecorder();
        } catch {
            // The recorder is already broken; releasing the tracks is what counts.
        }
        settle({ kind: 'error', reason });
    };
    const cancel = () => {
        discarded = true;
        try {
            stopRecorder();
        } catch {
            // Same as above.
        }
        settle({ kind: 'cancelled' });
    };
    const stop = () => {
        if (settled) return;
        if (!recorder) {
            cancel();
            return;
        }
        try {
            stopRecorder();
        } catch {
            fail('failed');
        }
    };

    const open = async () => {
        let opened: MediaStream;
        try {
            opened = await env.getUserMedia({ audio: true });
        } catch (error) {
            const name = (error as { name?: string } | null)?.name;
            settle({ kind: 'error', reason: name === 'NotAllowedError' || name === 'SecurityError' ? 'permission' : 'unavailable' });
            return;
        }
        if (settled) {
            opened.getTracks().forEach((track) => track.stop());
            return;
        }
        stream = opened;
        try {
            const mimeType = pickRecorderMimeType((type) => env.Recorder.isTypeSupported(type));
            recorder = new env.Recorder(opened, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 64_000 });
            const type = recorder.mimeType || mimeType || 'audio/webm';
            recorder.ondataavailable = (event: BlobEvent) => {
                if (discarded || failure || !event.data || event.data.size === 0) return;
                bytes += event.data.size;
                if (bytes > maxBytes) {
                    fail('too_large');
                    return;
                }
                chunks.push(event.data);
            };
            recorder.onerror = () => fail('failed');
            recorder.onstop = () => {
                if (discarded || failure) return;
                settle(chunks.length > 0
                    ? { kind: 'audio', blob: new Blob(chunks, { type }) }
                    : { kind: 'error', reason: 'empty' });
            };
            recorder.start(1000);
            timer = setTimeout(stop, options.maxMs ?? VOICE_MAX_RECORD_MS);
            options.onStart?.();
        } catch {
            fail('failed');
        }
    };
    void open();

    return { result, stop, cancel };
}

/** Browser speech recognition, used only after the person opts in on a desktop. */
export interface SpeechRecognitionLike {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    onresult: ((event: any) => void) | null;
    onerror: ((event: { error?: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
    abort(): void;
}

export type SpeechResult =
    | { kind: 'text'; text: string }
    | { kind: 'cancelled' }
    | { kind: 'error'; reason: VoiceFailure };

export function startSpeechDictation(
    Recognition: new () => SpeechRecognitionLike,
    options: { lang: string; maxMs?: number },
): { result: Promise<SpeechResult>; stop(): void; cancel(): void } {
    let resolve!: (result: SpeechResult) => void;
    const result = new Promise<SpeechResult>((done) => { resolve = done; });
    const parts: string[] = [];
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let recognition: SpeechRecognitionLike | null = null;
    const settle = (value: SpeechResult) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(value);
    };
    const stop = () => recognition?.stop();
    const cancel = () => {
        settle({ kind: 'cancelled' });
        recognition?.abort();
    };
    try {
        recognition = new Recognition();
        recognition.lang = options.lang;
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.onresult = (event) => {
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const entry = event.results[i];
                if (entry.isFinal) parts.push(String(entry[0].transcript).trim());
            }
        };
        recognition.onerror = (event) => {
            if (event.error === 'no-speech' || event.error === 'aborted') return;
            settle({ kind: 'error', reason: event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'permission' : 'failed' });
        };
        recognition.onend = () => {
            const text = parts.filter(Boolean).join(' ');
            settle(text ? { kind: 'text', text } : { kind: 'error', reason: 'empty' });
        };
        recognition.start();
        timer = setTimeout(stop, options.maxMs ?? VOICE_MAX_RECORD_MS);
    } catch {
        settle({ kind: 'error', reason: 'failed' });
    }
    return { result, stop, cancel };
}

/** Phones and tablets are excluded from the browser-speech fallback. */
export function isDesktopBrowser(nav: { userAgent: string; maxTouchPoints?: number }): boolean {
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)) return false;
    // iPadOS reports a Macintosh user agent; the touch points give it away.
    return !(/Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1);
}
