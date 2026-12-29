/**
 * Dictation for a composer. Prefers the server's Whisper proxy; falls back to the
 * desktop browser's speech service only when this device opted in. Recognized
 * text is handed to the caller to append. Nothing is ever sent automatically.
 *
 * `scopeKey` ties a recording to one place: changing it, disabling, or unmounting
 * releases the microphone and drops any pending result.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { VoicePublicConfig } from 'lmc-wire';
import { getVoiceConfig, transcribeVoiceAudio, VoiceAudioTooLargeError } from '@/sync/apiVoiceProxy';
import { useLocalSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { getDateLocale } from '@/text';
import {
    isDesktopBrowser,
    startSpeechDictation,
    startVoiceRecording,
    type SpeechRecognitionLike,
    type VoiceFailure,
    type VoiceRecorderEnv,
} from './voiceRecorder';

export type VoiceEngine = 'server' | 'browser';
export type VoiceDictationPhase = 'idle' | 'recording' | 'transcribing';

const ERROR_KEYS = {
    permission: 'lmc.voice.errorPermission',
    unavailable: 'lmc.voice.errorUnavailable',
    too_large: 'lmc.voice.errorTooLarge',
    empty: 'lmc.voice.errorEmpty',
    failed: 'lmc.voice.errorFailed',
} as const satisfies Record<VoiceFailure, string>;

export type VoiceErrorKey = (typeof ERROR_KEYS)[VoiceFailure];

const CONFIG_STALE_MS = 60_000;
let cached: { token: string; at: number; config: Promise<VoicePublicConfig | null> } | null = null;

/** Call after an admin saves, so open composers and voice commander pick the change up. */
const configListeners = new Set<() => void>();
export function subscribeVoiceConfigInvalidation(listener: () => void): () => void {
    configListeners.add(listener);
    return () => { configListeners.delete(listener); };
}
export function invalidateVoiceConfig(): void {
    cached = null;
    for (const listener of configListeners) listener();
}

function loadConfig(token: string): Promise<VoicePublicConfig | null> {
    if (!cached || cached.token !== token || Date.now() - cached.at > CONFIG_STALE_MS) {
        cached = { token, at: Date.now(), config: getVoiceConfig().then((r) => r.config).catch(() => null) };
    }
    return cached.config;
}

export function recorderEnv(): VoiceRecorderEnv | null {
    if (Platform.OS !== 'web' || typeof MediaRecorder === 'undefined') return null;
    const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!devices?.getUserMedia) return null;
    return { getUserMedia: (constraints) => devices.getUserMedia(constraints), Recorder: MediaRecorder };
}

export function browserSpeechRecognition(): (new () => SpeechRecognitionLike) | null {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof navigator === 'undefined') return null;
    if (!isDesktopBrowser(navigator)) return null;
    const scope = window as any;
    return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

export function useVoiceDictation({ scopeKey, enabled = true, onText }: {
    scopeKey: string;
    enabled?: boolean;
    onText: (text: string) => void;
}) {
    const browserOptIn = useLocalSetting('voiceBrowserSpeechEnabled');
    const [config, setConfig] = React.useState<VoicePublicConfig | null>(null);
    const [phase, setPhase] = React.useState<VoiceDictationPhase>('idle');
    const [startedAt, setStartedAt] = React.useState<number | null>(null);
    const [errorKey, setErrorKey] = React.useState<VoiceErrorKey | null>(null);
    const sessionRef = React.useRef<{ stop(): void; cancel(): void } | null>(null);
    const uploadRef = React.useRef<AbortController | null>(null);
    const runRef = React.useRef(0);
    const onTextRef = React.useRef(onText);
    onTextRef.current = onText;

    React.useEffect(() => {
        if (Platform.OS !== 'web' || !enabled) return;
        let alive = true;
        const load = () => {
            const token = sync.getCredentials()?.token;
            if (token) void loadConfig(token).then((next) => { if (alive) setConfig(next); });
        };
        load();
        configListeners.add(load);
        return () => {
            alive = false;
            configListeners.delete(load);
        };
    }, [enabled]);

    const engine: VoiceEngine | null = !enabled ? null
        : config?.enabled && recorderEnv() ? 'server'
            : browserOptIn && browserSpeechRecognition() ? 'browser'
                : null;

    const reset = React.useCallback(() => {
        sessionRef.current = null;
        uploadRef.current = null;
        setPhase('idle');
        setStartedAt(null);
    }, []);

    const cancel = React.useCallback(() => {
        runRef.current += 1;
        sessionRef.current?.cancel();
        uploadRef.current?.abort();
        reset();
    }, [reset]);

    // Release the microphone when the composer goes away or changes owner.
    React.useEffect(() => cancel, [scopeKey, enabled, cancel]);

    const finish = React.useCallback((run: number, outcome: { text?: string; error?: VoiceFailure }) => {
        if (run !== runRef.current) return;
        reset();
        if (outcome.error) setErrorKey(ERROR_KEYS[outcome.error]);
        else if (outcome.text?.trim()) onTextRef.current(outcome.text.trim());
        else setErrorKey(ERROR_KEYS.empty);
    }, [reset]);

    const start = React.useCallback(() => {
        // A second tap can arrive before the phase re-renders; never open two microphones.
        if (sessionRef.current || uploadRef.current) return;
        const env = recorderEnv();
        const Recognition = browserSpeechRecognition();
        setErrorKey(null);
        const run = ++runRef.current;
        if (engine === 'server' && env) {
            const recording = startVoiceRecording(env, { onStart: () => setStartedAt(Date.now()) });
            sessionRef.current = recording;
            setPhase('recording');
            void recording.result.then(async (result) => {
                if (run !== runRef.current) return;
                if (result.kind === 'cancelled') return reset();
                if (result.kind === 'error') return finish(run, { error: result.reason });
                sessionRef.current = null;
                setPhase('transcribing');
                const upload = new AbortController();
                uploadRef.current = upload;
                const timeout = setTimeout(() => upload.abort(), 130_000);
                try {
                    const { text } = await transcribeVoiceAudio(result.blob, upload.signal);
                    finish(run, { text });
                } catch (error) {
                    finish(run, { error: error instanceof VoiceAudioTooLargeError ? 'too_large' : 'failed' });
                } finally {
                    clearTimeout(timeout);
                }
            });
        } else if (engine === 'browser' && Recognition) {
            const dictation = startSpeechDictation(Recognition, { lang: getDateLocale() });
            sessionRef.current = dictation;
            setStartedAt(Date.now());
            setPhase('recording');
            void dictation.result.then((result) => {
                if (run !== runRef.current) return;
                if (result.kind === 'cancelled') return reset();
                finish(run, result.kind === 'text' ? { text: result.text } : { error: result.reason });
            });
        }
    }, [engine, finish, reset]);

    const stop = React.useCallback(() => sessionRef.current?.stop(), []);

    const toggle = React.useCallback(() => {
        if (phase === 'recording') stop();
        else if (phase === 'idle') start();
    }, [phase, start, stop]);

    const dismissError = React.useCallback(() => setErrorKey(null), []);

    return {
        available: engine !== null,
        engine,
        phase,
        startedAt,
        errorKey,
        toggle,
        stop,
        cancel,
        dismissError,
    };
}

export type VoiceDictation = ReturnType<typeof useVoiceDictation>;
