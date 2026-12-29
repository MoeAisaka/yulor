/**
 * Web Audio RMS Voice Activity Detection (VAD) wrapper around MediaRecorder.
 * Detects speech onset and trailing silence to auto-commit spoken commands hands-free,
 * emits normalized `0..1` audio levels for waveform rendering, and guarantees zero
 * AudioContext / MediaStream / timer leaks across stop, auto-commit, cancel, and error paths.
 */
import {
    pickRecorderMimeType,
    VOICE_MAX_RECORD_BYTES,
    type VoiceFailure,
    type VoiceRecorderEnv,
    type VoiceRecording,
    type VoiceRecordingResult,
} from '../voiceRecorder';

export interface VadRecordingOptions {
    onStart?: () => void;
    onLevel?: (level: number) => void;
    onSpeechStart?: () => void;
    /** Trailing silence duration (ms) after speech onset before auto-committing. Default 1350ms. */
    silenceMs?: number;
    /** Maximum wait (ms) for initial speech before stopping cleanly. Default 10000ms. */
    noSpeechTimeoutMs?: number;
    /** Maximum recording duration (ms). Default 45000ms. */
    maxMs?: number;
    maxBytes?: number;
    /** Normalized RMS threshold (0..1) that counts as voice activity. Default 0.022. */
    speechThreshold?: number;
    /** Minimum consecutive speech duration (ms) to arm silence auto-stop. Default 180ms. */
    minSpeechMs?: number;
    /** When false, disables silence auto-stop while keeping live audio level metering. Default true. */
    autoStopOnSilence?: boolean;
}

export function computeRmsFromTimeDomain(samples: Uint8Array): number {
    if (samples.length === 0) return 0;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
        const centered = (samples[i] - 128) / 128;
        sumSq += centered * centered;
    }
    return Math.sqrt(sumSq / samples.length);
}

export function startVadVoiceRecording(
    env: VoiceRecorderEnv,
    options: VadRecordingOptions = {},
): VoiceRecording {
    const maxBytes = options.maxBytes ?? VOICE_MAX_RECORD_BYTES;
    const maxMs = options.maxMs ?? 45_000;
    const silenceMs = options.silenceMs ?? 1_350;
    const noSpeechTimeoutMs = options.noSpeechTimeoutMs ?? 10_000;
    const speechThreshold = options.speechThreshold ?? 0.022;
    const minSpeechMs = options.minSpeechMs ?? 180;
    const autoStopOnSilence = options.autoStopOnSilence !== false;

    const chunks: Blob[] = [];
    let bytes = 0;
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let audioCtx: AudioContext | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let discarded = false;
    let failure: VoiceFailure | null = null;
    let resolve!: (result: VoiceRecordingResult) => void;
    const result = new Promise<VoiceRecordingResult>((done) => { resolve = done; });

    const release = () => {
        if (pollTimer !== null) clearInterval(pollTimer);
        pollTimer = null;
        if (hardTimer !== null) clearTimeout(hardTimer);
        hardTimer = null;
        if (audioCtx) {
            const ctx = audioCtx;
            audioCtx = null;
            void ctx.close().catch(() => {});
        }
        stream?.getTracks().forEach((track) => track.stop());
        stream = null;
        options.onLevel?.(0);
    };

    const settle = (value: VoiceRecordingResult) => {
        if (settled) return;
        settled = true;
        release();
        resolve(value);
    };

    const stopRecorder = () => {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        release();
    };

    const fail = (reason: VoiceFailure) => {
        failure = reason;
        try { stopRecorder(); } catch {}
        settle({ kind: 'error', reason });
    };

    const cancel = () => {
        discarded = true;
        try { stopRecorder(); } catch {}
        settle({ kind: 'cancelled' });
    };

    const stop = () => {
        if (settled) return;
        if (!recorder) {
            cancel();
            return;
        }
        try { stopRecorder(); } catch { fail('failed'); }
    };

    const open = async () => {
        let opened: MediaStream;
        try {
            opened = await env.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                },
            });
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

            // Attach Web Audio RMS analyser when supported for live metering & silence auto-commit.
            const AudioCtxCtor = typeof window !== 'undefined'
                ? ((window as any).AudioContext ?? (window as any).webkitAudioContext)
                : null;
            if (typeof AudioCtxCtor === 'function') {
                try {
                    audioCtx = new AudioCtxCtor();
                    const source = audioCtx!.createMediaStreamSource(opened);
                    const analyser = audioCtx!.createAnalyser();
                    analyser.fftSize = 512;
                    source.connect(analyser);
                    const buf = new Uint8Array(analyser.fftSize);
                    const startedAt = Date.now();
                    let speechConfirmed = false;
                    let speechAccumMs = 0;
                    let lastSpeechAt = 0;

                    pollTimer = setInterval(() => {
                        if (settled || !stream) return;
                        analyser.getByteTimeDomainData(buf);
                        const rms = computeRmsFromTimeDomain(buf);
                        const normalized = Math.min(1, rms / 0.18);
                        options.onLevel?.(normalized);
                        const now = Date.now();
                        if (rms >= speechThreshold) {
                            speechAccumMs += 60;
                            lastSpeechAt = now;
                            if (!speechConfirmed && speechAccumMs >= minSpeechMs) {
                                speechConfirmed = true;
                                options.onSpeechStart?.();
                            }
                        } else if (!speechConfirmed) {
                            speechAccumMs = Math.max(0, speechAccumMs - 30);
                        }
                        if (autoStopOnSilence) {
                            if (speechConfirmed && lastSpeechAt > 0 && now - lastSpeechAt >= silenceMs) {
                                stop();
                            } else if (!speechConfirmed && now - startedAt >= noSpeechTimeoutMs) {
                                fail('empty');
                            }
                        }
                    }, 60);
                } catch {
                    // Gracefully degrade to manual stop if AudioContext fails to open.
                    if (audioCtx) {
                        void audioCtx.close().catch(() => {});
                        audioCtx = null;
                    }
                }
            }

            recorder.start(250);
            hardTimer = setTimeout(stop, maxMs);
            options.onStart?.();
        } catch {
            fail('failed');
        }
    };
    void open();

    return { result, stop, cancel };
}
