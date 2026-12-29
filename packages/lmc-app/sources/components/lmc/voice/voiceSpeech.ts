/**
 * Short, barge-in-safe spoken confirmation playback.
 * Strips code/markdown, caps output length so responses stay brief (3-8s),
 * prefers server TTS proxy when configured, and falls back to browser Web Speech TTS.
 */
import { fetchVoiceTtsAudio } from '@/sync/apiVoiceProxy';

export interface SpeechHandle {
    cancel(): void;
    done: Promise<void>;
}

export function sanitizeSpokenText(raw: string, maxLen = 120): string {
    const clean = raw
        .replace(/```[\s\S]*?```/g, '')
        .replace(/`[^`]*`/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[*#_~>[\]]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export function speakShortConfirmation(
    rawText: string,
    options: { lang?: string; useServerTts?: boolean; muted?: boolean } = {},
): SpeechHandle {
    const text = sanitizeSpokenText(rawText);
    if (options.muted || !text || typeof window === 'undefined') {
        return { cancel: () => {}, done: Promise.resolve() };
    }

    let cancelled = false;
    let audioEl: HTMLAudioElement | null = null;
    let objectUrl: string | null = null;
    let abortCtrl: AbortController | null = null;
    let finishResolve!: () => void;
    const done = new Promise<void>((resolve) => { finishResolve = resolve; });

    const cleanupAudio = () => {
        if (audioEl) {
            try {
                audioEl.pause();
                audioEl.src = '';
            } catch {}
            audioEl = null;
        }
        if (objectUrl) {
            try { URL.revokeObjectURL(objectUrl); } catch {}
            objectUrl = null;
        }
    };

    const cancel = () => {
        if (cancelled) return;
        cancelled = true;
        abortCtrl?.abort();
        cleanupAudio();
        try { window.speechSynthesis?.cancel(); } catch {}
        finishResolve();
    };

    const speakWithBrowser = () => {
        if (cancelled) return finishResolve();
        const synth = window.speechSynthesis;
        const Utterance = (window as any).SpeechSynthesisUtterance;
        if (!synth || typeof Utterance !== 'function') {
            return finishResolve();
        }
        try {
            synth.cancel();
            const utter = new Utterance(text);
            if (options.lang) utter.lang = options.lang;
            utter.rate = 1.08;
            utter.onend = () => finishResolve();
            utter.onerror = () => finishResolve();
            synth.speak(utter);
        } catch {
            finishResolve();
        }
    };

    void (async () => {
        if (options.useServerTts) {
            abortCtrl = new AbortController();
            const blob = await fetchVoiceTtsAudio(text, { signal: abortCtrl.signal });
            if (cancelled) return;
            if (blob && blob.size > 0 && typeof Audio !== 'undefined' && typeof URL?.createObjectURL === 'function') {
                objectUrl = URL.createObjectURL(blob);
                audioEl = new Audio(objectUrl);
                audioEl.onended = () => {
                    cleanupAudio();
                    finishResolve();
                };
                audioEl.onerror = () => {
                    cleanupAudio();
                    speakWithBrowser();
                };
                try {
                    await audioEl.play();
                    return;
                } catch {
                    cleanupAudio();
                }
            }
        }
        speakWithBrowser();
    })();

    return { cancel, done };
}
