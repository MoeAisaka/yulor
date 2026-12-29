/**
 * Voice input settings. Full admins (the server returns `adminConfig` only to
 * them) configure the Whisper endpoint; anyone on a desktop browser can opt in to
 * the browser's own speech service. Renders nothing when neither applies.
 */
import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { VoiceAdminConfig } from 'lmc-wire';
import { ItemGroup } from '@/components/ItemGroup';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uiFont, uiTones } from '@/components/ui/tokens';
import { getVoiceConfig, updateVoiceConfig, type VoiceConfigPatch } from '@/sync/apiVoiceProxy';
import { useLocalSettingMutable } from '@/sync/storage';
import { isChineseLanguage, t } from '@/text';
import { MissionButton, MissionCheckbox, MissionField } from './missionUi';
import { browserSpeechRecognition, invalidateVoiceConfig, useVoiceDictation } from './useVoiceDictation';
import { VoiceDictationStatus, VoiceInputButton } from './VoiceInputButton';

interface Form {
    enabled: boolean;
    whisperBaseUrl: string;
    model: string;
    language: string;
    timeoutSeconds: string;
    apiKey: string;
    commanderEnabled: boolean;
    directorBaseUrl: string;
    directorModel: string;
    directorApiKey: string;
    ttsBaseUrl: string;
    ttsModel: string;
    ttsVoice: string;
    ttsApiKey: string;
}

const toForm = (config: VoiceAdminConfig): Form => ({
    enabled: config.enabled,
    whisperBaseUrl: config.whisperBaseUrl,
    model: config.model,
    language: config.language,
    timeoutSeconds: String(Math.round(config.timeoutMs / 1000)),
    apiKey: '',
    commanderEnabled: config.commanderEnabled !== false,
    directorBaseUrl: config.directorBaseUrl ?? '',
    directorModel: config.directorModel ?? '',
    directorApiKey: '',
    ttsBaseUrl: config.ttsBaseUrl ?? '',
    ttsModel: config.ttsModel ?? '',
    ttsVoice: config.ttsVoice ?? '',
    ttsApiKey: '',
});

/** Records a short sample through the same path the composer uses. */
function VoiceTest() {
    const { theme } = useUnistyles();
    const [heard, setHeard] = React.useState('');
    const dictation = useVoiceDictation({ scopeKey: 'voice-settings-test', onText: setHeard });
    if (!dictation.available) return null;
    return (
        <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <VoiceInputButton dictation={dictation} />
                <Text selectable style={{ flex: 1, minWidth: 0, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                    {heard || t('lmc.voice.testHint')}
                </Text>
            </View>
            <VoiceDictationStatus dictation={dictation} />
        </View>
    );
}

export function VoiceAdminCard() {
    const { theme } = useUnistyles();
    const [admin, setAdmin] = React.useState<VoiceAdminConfig | null>(null);
    const [form, setForm] = React.useState<Form | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [status, setStatus] = React.useState<{ ok: boolean; text: string } | null>(null);
    const [browserSpeech, setBrowserSpeech] = useLocalSettingMutable('voiceBrowserSpeechEnabled');
    const browserAvailable = browserSpeechRecognition() !== null;

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        let alive = true;
        void getVoiceConfig().then((response) => {
            if (!alive || !response.adminConfig) return;
            setAdmin(response.adminConfig);
            setForm(toForm(response.adminConfig));
        }).catch(() => {});
        return () => { alive = false; };
    }, []);

    if (Platform.OS !== 'web' || (!admin && !browserAvailable)) return null;

    const update = (patch: Partial<Form>) => {
        setStatus(null);
        setForm((current) => (current ? { ...current, ...patch } : current));
    };

    const save = async (patch: VoiceConfigPatch) => {
        setSaving(true);
        setStatus(null);
        try {
            const response = await updateVoiceConfig(patch);
            setAdmin(response.adminConfig);
            setForm(toForm(response.adminConfig));
            setStatus({ ok: true, text: t('lmc.voice.saved') });
            invalidateVoiceConfig();
        } catch (error) {
            const code = (error as { code?: string }).code;
            setStatus({
                ok: false,
                text: code === 'invalid_whisper_url' || code === 'blocked_whisper_url' || code === 'whisper_url_required'
                    ? t('lmc.voice.invalidUrl')
                    : t('lmc.voice.saveFailed'),
            });
        } finally {
            setSaving(false);
        }
    };

    const submit = () => {
        if (!form) return;
        const seconds = Math.max(3, Math.min(120, parseInt(form.timeoutSeconds, 10) || 30));
        void save({
            enabled: form.enabled,
            whisperBaseUrl: form.whisperBaseUrl.trim(),
            model: form.model.trim(),
            language: form.language.trim(),
            timeoutMs: seconds * 1000,
            // Blank keeps the stored key, which the server never sends back.
            ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
            commanderEnabled: form.commanderEnabled,
            directorBaseUrl: form.directorBaseUrl.trim(),
            directorModel: form.directorModel.trim(),
            ...(form.directorApiKey.trim() ? { directorApiKey: form.directorApiKey.trim() } : {}),
            ttsBaseUrl: form.ttsBaseUrl.trim(),
            ttsModel: form.ttsModel.trim(),
            ttsVoice: form.ttsVoice.trim(),
            ...(form.ttsApiKey.trim() ? { ttsApiKey: form.ttsApiKey.trim() } : {}),
        });
    };

    const note = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const zh = isChineseLanguage();

    return (
        <ItemGroup title={t('lmc.voice.title')}>
            <View testID="voice-admin-card" style={{ padding: 12, gap: 10 }}>
                {admin && form ? (
                    <>
                        <Text style={note}>{t('lmc.voice.serverDescription')}</Text>
                        <MissionCheckbox testID="voice-enabled" checked={form.enabled} label={t('lmc.voice.enable')} onToggle={() => update({ enabled: !form.enabled })} />
                        <MissionField testID="voice-base-url" label={t('lmc.voice.baseUrl')} value={form.whisperBaseUrl} maxLength={512} autoCapitalize="none" autoCorrect={false} placeholder="http://whisper.example.internal:8000/v1" onChangeText={(whisperBaseUrl) => update({ whisperBaseUrl })} />
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexGrow: 2, flexBasis: 150, minWidth: 0 }}>
                                <MissionField label={t('lmc.voice.model')} value={form.model} maxLength={128} autoCapitalize="none" autoCorrect={false} onChangeText={(model) => update({ model })} />
                            </View>
                            <View style={{ flexGrow: 1, flexBasis: 90, minWidth: 0 }}>
                                <MissionField label={t('lmc.voice.language')} value={form.language} maxLength={32} autoCapitalize="none" autoCorrect={false} placeholder="auto" onChangeText={(language) => update({ language })} />
                            </View>
                            <View style={{ flexGrow: 1, flexBasis: 90, minWidth: 0 }}>
                                <MissionField label={t('lmc.voice.timeout')} value={form.timeoutSeconds} keyboardType="number-pad" onChangeText={(value) => update({ timeoutSeconds: value.replace(/[^\d]/g, '') })} />
                            </View>
                        </View>
                        <MissionField
                            testID="voice-api-key"
                            label={t('lmc.voice.apiKey')}
                            hint={admin.hasApiKey ? t('lmc.voice.apiKeyStored') : t('lmc.voice.apiKeyNone')}
                            value={form.apiKey}
                            maxLength={512}
                            secureTextEntry
                            autoComplete="off"
                            autoCapitalize="none"
                            autoCorrect={false}
                            onChangeText={(apiKey) => update({ apiKey })}
                        />
                        <MissionCheckbox
                            testID="voice-commander-enabled"
                            checked={form.commanderEnabled}
                            label={zh ? '启用无缝语音指挥（VAD 自动停顿提交、打断改向、语音播报反馈）' : 'Enable Seamless Voice Commander (VAD auto-commit, barge-in steer, spoken confirmation)'}
                            onToggle={() => update({ commanderEnabled: !form.commanderEnabled })}
                        />
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexGrow: 2, flexBasis: 190, minWidth: 0 }}>
                                <MissionField
                                    testID="voice-director-url"
                                    label={zh ? '意图路由模型地址（可选，如本地 OpenAI 兼容端点）' : 'Intent Director Endpoint (optional OpenAI-compatible URL)'}
                                    value={form.directorBaseUrl}
                                    maxLength={512}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder="http://llm.example.internal:8000/v1"
                                    onChangeText={(directorBaseUrl) => update({ directorBaseUrl })}
                                />
                            </View>
                            <View style={{ flexGrow: 1, flexBasis: 120, minWidth: 0 }}>
                                <MissionField
                                    testID="voice-director-model"
                                    label={zh ? '路由模型名（可选）' : 'Director Model (optional)'}
                                    value={form.directorModel}
                                    maxLength={128}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder="local-director-model"
                                    onChangeText={(directorModel) => update({ directorModel })}
                                />
                            </View>
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexGrow: 2, flexBasis: 190, minWidth: 0 }}>
                                <MissionField
                                    testID="voice-tts-url"
                                    label={zh ? '服务端 TTS 地址（可选，留空自动使用浏览器本地播报）' : 'Server TTS Endpoint (optional; falls back to browser speech)'}
                                    value={form.ttsBaseUrl}
                                    maxLength={512}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder="http://tts.example.internal:8000/v1"
                                    onChangeText={(ttsBaseUrl) => update({ ttsBaseUrl })}
                                />
                            </View>
                            <View style={{ flexGrow: 1, flexBasis: 90, minWidth: 0 }}>
                                <MissionField
                                    testID="voice-tts-voice"
                                    label={zh ? '播报音色' : 'TTS Voice'}
                                    value={form.ttsVoice}
                                    maxLength={64}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder="alloy"
                                    onChangeText={(ttsVoice) => update({ ttsVoice })}
                                />
                            </View>
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                            {admin.hasApiKey ? (
                                <MissionButton testID="voice-clear-key" kind="danger" label={t('lmc.voice.clearKey')} disabled={saving} onPress={() => void save({ apiKey: null })} />
                            ) : null}
                            <MissionButton testID="voice-save" kind="primary" label={t('common.save')} busy={saving} onPress={submit} />
                        </View>
                        {status ? <Text style={{ ...note, color: uiTones(theme)[status.ok ? 'success' : 'danger'].fg }}>{status.text}</Text> : null}
                    </>
                ) : null}
                {browserAvailable ? (
                    <View style={{ gap: 4 }}>
                        <MissionCheckbox testID="voice-browser-speech" checked={browserSpeech} label={t('lmc.voice.browserToggle')} onToggle={() => setBrowserSpeech(!browserSpeech)} />
                        <Text style={note}>{t('lmc.voice.browserPrivacy')}</Text>
                    </View>
                ) : null}
                <VoiceTest />
            </View>
        </ItemGroup>
    );
}
