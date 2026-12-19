/** Client for the server-side Whisper proxy. Audio is sent as a raw body and never stored. */
import {
    VOICE_MAX_AUDIO_BYTES,
    type VoiceAdminConfig,
    type VoicePublicConfig,
    type VoiceTranscribeResponse,
} from 'lmc-wire';
import { accountRequest } from './apiAccounts';

export interface VoiceConfigResponse {
    ok: true;
    config: VoicePublicConfig;
    /** Present only when the signed-in account is a full admin. */
    adminConfig?: VoiceAdminConfig;
}

export interface VoiceConfigPatch {
    enabled?: boolean;
    whisperBaseUrl?: string;
    model?: string;
    language?: string;
    timeoutMs?: number;
    /** `null` clears the stored key; omitted keeps it. */
    apiKey?: string | null;
}

/** The server may wait up to 120s on Whisper; allow a little more on top. */
const TRANSCRIBE_TIMEOUT_MS = 130_000;

export const getVoiceConfig = () => accountRequest<VoiceConfigResponse>('/v1/lmc/voice/config');

export const updateVoiceConfig = (patch: VoiceConfigPatch) =>
    accountRequest<VoiceConfigResponse & { adminConfig: VoiceAdminConfig }>('/v1/lmc/voice/config', {
        method: 'PUT',
        body: JSON.stringify(patch),
    });

export class VoiceAudioTooLargeError extends Error {
    readonly code = 'audio_too_large';
    constructor() {
        super('audio_too_large');
        this.name = 'VoiceAudioTooLargeError';
    }
}

export async function transcribeVoiceAudio(audio: Blob, signal?: AbortSignal): Promise<VoiceTranscribeResponse> {
    if (audio.size > VOICE_MAX_AUDIO_BYTES) throw new VoiceAudioTooLargeError();
    return accountRequest<VoiceTranscribeResponse>('/v1/lmc/voice/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': audio.type || 'audio/webm' },
        body: audio,
        signal: signal ?? AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
    });
}
