/** Making a main shell skin for the workshop: twelve colours for each mode, a faint picture and a small sticker, with the shell drawn live beside them. */
import * as React from 'react';
import { Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { submitWorkshopItem } from '@/sync/apiHonors';
import { refreshMyHonors } from '@/sync/useMemberHonors';
import { t } from '@/text';
import {
    DEFAULT_SHELL_SKIN_TOKENS, SHELL_SKIN_LIMITS, SHELL_SKIN_NAME_MAX, SHELL_SKIN_TEXT_PAIRS, SHELL_SKIN_TOKEN_KEYS, isShellSkinHex, lowestShellSkinContrast, safeShellSkinBackgroundOpacity, shellSkinIssues, shellSkinNames, shellSkinTokenIssues,
    type ShellSkinConfig, type ShellSkinIssue, type ShellSkinScheme, type ShellSkinStickerPosition, type ShellSkinTokenKey,
} from '@/utils/lmc/shellSkin';
import { MissionBadge, MissionButton, MissionField, MissionNotice, MissionSegmented } from '../missionUi';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { MiniShellPreview } from './MiniShellPreview';
import { pickShopImage, type PickedShopImage, type ShopImageProblem } from './shopImagePicker';

export function shellSkinTokenLabel(token: ShellSkinTokenKey): string {
    switch (token) {
        case 'canvasBg': return t('lmc.shellSkin.canvasBg');
        case 'canvasText': return t('lmc.shellSkin.canvasText');
        case 'canvasTextMuted': return t('lmc.shellSkin.canvasTextMuted');
        case 'sidebarBg': return t('lmc.shellSkin.sidebarBg');
        case 'sidebarActiveBg': return t('lmc.shellSkin.sidebarActiveBg');
        case 'sidebarActiveText': return t('lmc.shellSkin.sidebarActiveText');
        case 'accent': return t('lmc.shellSkin.accent');
        case 'accentText': return t('lmc.shellSkin.accentText');
        case 'composerBg': return t('lmc.shellSkin.composerBg');
        case 'composerBorder': return t('lmc.shellSkin.composerBorder');
        case 'headerBg': return t('lmc.shellSkin.headerBg');
        case 'headerTint': return t('lmc.shellSkin.headerTint');
    }
}

const schemeLabel = (scheme: ShellSkinScheme) => (scheme === 'dark' ? t('lmc.shellSkin.dark') : t('lmc.shellSkin.light'));

function issueText(issue: ShellSkinIssue): string {
    const scheme = schemeLabel(issue.scheme);
    switch (issue.kind) {
        case 'color': return t('lmc.shellSkin.badColor', { scheme, name: shellSkinTokenLabel(issue.token) });
        case 'polarity': return issue.scheme === 'light' ? t('lmc.shellSkin.tooDark', { name: shellSkinTokenLabel(issue.ground) }) : t('lmc.shellSkin.tooLight', { name: shellSkinTokenLabel(issue.ground) });
        // Rounded down: a ratio just under the line must not read as if it had met it.
        case 'contrast': return t('lmc.shellSkin.lowContrast', { scheme, ink: shellSkinTokenLabel(issue.ink), ground: shellSkinTokenLabel(issue.ground), ratio: floorRatio(issue.ratio) });
    }
}
const floorRatio = (ratio: number) => (Math.floor(ratio * 10) / 10).toFixed(1);

function problemText(problem: ShopImageProblem): string {
    return problem === 'type' ? t('lmc.shellSkin.imageType') : problem === 'size' ? t('lmc.shellSkin.imageSize') : t('lmc.shellSkin.imageRead');
}

/** One colour: a swatch that opens the browser's picker, and its code to type or paste. */
function ColorField({ token, scheme, value, bad, onChange }: { token: ShellSkinTokenKey; scheme: ShellSkinScheme; value: string; bad: boolean; onChange: (value: string) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const label = shellSkinTokenLabel(token);
    const swatch = isShellSkinHex(value) ? value : '#000000';
    // The worst text this colour takes part in, so a poor choice shows where it was made.
    const against = SHELL_SKIN_TEXT_PAIRS.some((pair) => pair.includes(token));
    return (
        <View style={{ flexGrow: 1, flexBasis: 150, minWidth: 0, gap: 4 }}>
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 36, paddingHorizontal: 6, borderRadius: uiRadius.control, borderWidth: 1, borderColor: bad ? theme.colors.textDestructive : colors.border, backgroundColor: colors.subtle }}>
                {Platform.OS === 'web' ? React.createElement('input', {
                    type: 'color', value: swatch, 'aria-label': label, 'data-testid': `shell-skin-pick-${scheme}-${token}`,
                    onChange: (event: { target: { value: string } }) => onChange(event.target.value.toUpperCase()),
                    style: { width: 26, height: 26, padding: 0, border: 'none', borderRadius: 6, background: 'transparent', cursor: 'pointer', flexShrink: 0 },
                }) : <View style={{ width: 24, height: 24, borderRadius: 6, backgroundColor: swatch, borderWidth: 1, borderColor: colors.border }} />}
                <TextInput testID={`shell-skin-hex-${scheme}-${token}`} accessibilityLabel={label} value={value} maxLength={7} autoCapitalize="characters" autoCorrect={false}
                    onChangeText={(text) => { const code = text.trim().toUpperCase(); onChange(code && !code.startsWith('#') ? `#${code}`.slice(0, 7) : code); }}
                    style={{ flex: 1, minWidth: 0, height: 32, fontSize: 13, color: theme.colors.text, ...Typography.mono(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }} />
                {bad && against ? <Ionicons name="alert-circle" size={15} color={theme.colors.textDestructive} /> : null}
            </View>
        </View>
    );
}

function Slider({ testID, label, value, range, step, format, onChange }: { testID: string; label: string; value: number; range: { min: number; max: number }; step: number; format: (value: number) => string; onChange: (value: number) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const set = (next: number) => onChange(Math.round(Math.max(range.min, Math.min(range.max, next)) * 100) / 100);
    return (
        <View style={{ flexGrow: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
                <Text testID={`${testID}-value`} style={{ ...uiFont.caption, color: theme.colors.text, fontVariant: ['tabular-nums'], ...Typography.default() }}>{format(value)}</Text>
            </View>
            {Platform.OS === 'web' ? React.createElement('input', {
                type: 'range', 'data-testid': testID, 'aria-label': label, 'aria-valuetext': format(value), min: range.min, max: range.max, step, value,
                onChange: (event: { target: { value: string } }) => set(Number(event.target.value)),
                style: { width: '100%', height: 32, margin: 0, accentColor: colors.brandInk, cursor: 'pointer', touchAction: 'pan-y' },
            }) : (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                    <MissionButton testID={`${testID}-less`} label="−" onPress={() => set(value - step * 2)} />
                    <MissionButton testID={`${testID}-more`} label="+" onPress={() => set(value + step * 2)} />
                </View>
            )}
        </View>
    );
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

export const ShellSkinCreatorDialog = React.memo(function ShellSkinCreatorDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const wide = useWindowDimensions().width >= 820;
    const [scheme, setScheme] = React.useState<ShellSkinScheme>(theme.dark ? 'dark' : 'light');
    const [nameZh, setNameZh] = React.useState('');
    const [nameEn, setNameEn] = React.useState('');
    const [config, setConfig] = React.useState<ShellSkinConfig>(() => ({
        light: { ...DEFAULT_SHELL_SKIN_TOKENS.light },
        dark: { ...DEFAULT_SHELL_SKIN_TOKENS.dark },
        backgroundOpacity: SHELL_SKIN_LIMITS.backgroundOpacity.fallback,
        readabilityScrim: SHELL_SKIN_LIMITS.readabilityScrim.fallback,
        cornerStickerSize: SHELL_SKIN_LIMITS.stickerSize.fallback,
        cornerStickerPosition: 'bottom-right',
    }));
    const [picture, setPicture] = React.useState<PickedShopImage | null>(null);
    const [sticker, setSticker] = React.useState<PickedShopImage | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const issues = React.useMemo(() => shellSkinIssues(config), [config]);
    const here = issues.filter((issue) => issue.scheme === scheme);
    const flawed = new Set(here.flatMap((issue) => (issue.kind === 'color' ? [issue.token] : issue.kind === 'polarity' ? [issue.ground] : [issue.ink, issue.ground])));
    const change = (patch: Partial<ShellSkinConfig>) => { setConfig((current) => ({ ...current, ...patch })); setError(null); };
    const setToken = (token: ShellSkinTokenKey, value: string) => { setConfig((current) => ({ ...current, [scheme]: { ...current[scheme], [token]: value } })); setError(null); };
    const choose = (put: (image: PickedShopImage) => void) => void pickShopImage((result) => {
        if (typeof result === 'string') { setError(problemText(result)); return; }
        setError(null);
        put(result);
    });
    const names = shellSkinNames(nameZh, nameEn);
    const blocked = names.problem !== null || issues.length > 0;
    const wanted = config.backgroundOpacity ?? 0;
    const shown = here.length === 0 ? safeShellSkinBackgroundOpacity(config[scheme], config.backgroundOpacity, config.readabilityScrim) : wanted;

    const submit = async () => {
        if (busy || blocked) return;
        setBusy(true);
        setError(null);
        try {
            await submitWorkshopItem({
                kind: 'shell_skin',
                nameZh: names.nameZh,
                nameEn: names.nameEn,
                shellSkinConfig: {
                    light: config.light,
                    dark: config.dark,
                    ...(picture ? { backgroundOpacity: config.backgroundOpacity, readabilityScrim: config.readabilityScrim } : {}),
                    ...(sticker ? { cornerStickerSize: config.cornerStickerSize, cornerStickerPosition: config.cornerStickerPosition } : {}),
                },
                ...(picture ? { image: { mimeType: picture.mimeType, base64: picture.base64 } } : {}),
                ...(sticker ? { stickerImage: { mimeType: sticker.mimeType, base64: sticker.base64 } } : {}),
            });
            void refreshMyHonors();
            showToast(t('lmc.shellSkin.submitted'), 'success');
            onClose?.();
        } catch (failure) {
            setError(failure instanceof Error && failure.message ? failure.message : t('lmc.sharing.actionFailed'));
            setBusy(false);
        }
    };

    const heading = (text: string) => <Text accessibilityRole="header" style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{text}</Text>;
    const image = (id: string, label: string, hint: string, value: PickedShopImage | null, put: (image: PickedShopImage | null) => void) => (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1, minWidth: 160 }}>
                {heading(label)}
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text>
            </View>
            {value ? <MissionButton testID={`shell-skin-${id}-remove`} label={t('lmc.shellSkin.remove')} onPress={() => put(null)} /> : null}
            <MissionButton testID={`shell-skin-${id}-choose`} icon="image-outline" label={value ? t('lmc.shellSkin.replace') : t('lmc.shellSkin.choose')} onPress={() => choose(put)} />
        </View>
    );
    const badge = (of: ShellSkinScheme) => {
        const failing = shellSkinTokenIssues(config[of], of).length > 0;
        const ratio = floorRatio(lowestShellSkinContrast(config[of]));
        return <MissionBadge testID={`shell-skin-contrast-${of}`} tone={failing ? 'danger' : 'success'} label={failing ? t('lmc.shellSkin.contrastFail', { scheme: schemeLabel(of), ratio }) : t('lmc.shellSkin.contrastPass', { scheme: schemeLabel(of), ratio })} />;
    };

    return (
        <UtilityDialog title={t('lmc.shellSkin.create')} onClose={onClose} maxWidth={920} testID="shell-skin-creator">
            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 18 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.shellSkin.createHint')}</Text>
                <View style={{ flexDirection: wide ? 'row' : 'column', gap: 12 }}>
                    <View style={wide ? { flex: 1, minWidth: 0 } : undefined}><MissionField testID="shell-skin-name-zh" label={t('lmc.shellSkin.nameZh')} value={nameZh} onChangeText={setNameZh} maxLength={SHELL_SKIN_NAME_MAX.zh} /></View>
                    <View style={wide ? { flex: 1, minWidth: 0 } : undefined}><MissionField testID="shell-skin-name-en" label={t('lmc.shellSkin.nameEn')} value={nameEn} onChangeText={setNameEn} maxLength={SHELL_SKIN_NAME_MAX.en} /></View>
                </View>
                {names.problem === 'zh' || names.problem === 'en' ? (
                    <MissionNotice testID="shell-skin-name-problem" tone="danger" icon="alert-circle-outline">
                        {names.problem === 'zh' ? t('lmc.shellSkin.nameNeedsZh', { max: SHELL_SKIN_NAME_MAX.zh }) : t('lmc.shellSkin.nameEnLong', { max: SHELL_SKIN_NAME_MAX.en })}
                    </MissionNotice>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                    <MissionSegmented<ShellSkinScheme> testID="shell-skin-scheme" fit value={scheme} onChange={setScheme} options={[{ value: 'light', label: t('lmc.shellSkin.light') }, { value: 'dark', label: t('lmc.shellSkin.dark') }]} />
                    {badge('light')}
                    {badge('dark')}
                </View>
                <View style={{ flexDirection: wide ? 'row' : 'column-reverse', gap: 18 }}>
                    <View style={wide ? { flex: 1, minWidth: 0 } : undefined}>
                        <View testID="shell-skin-colors" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                            {SHELL_SKIN_TOKEN_KEYS.map((token) => <ColorField key={`${scheme}-${token}`} token={token} scheme={scheme} value={config[scheme][token]} bad={flawed.has(token)} onChange={(value) => setToken(token, value)} />)}
                        </View>
                    </View>
                    <View style={{ width: wide ? 380 : '100%', gap: 10 }}>
                        <View style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
                            <MiniShellPreview testID="shell-skin-preview" config={config} scheme={scheme} pictureSrc={picture?.src} stickerSrc={sticker?.src} height={230} />
                        </View>
                        {here.length > 0 ? (
                            <MissionNotice testID="shell-skin-issues" tone="danger" icon="alert-circle-outline">{here.slice(0, 4).map(issueText).join('\n')}</MissionNotice>
                        ) : <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.shellSkin.scopeNote')}</Text>}
                    </View>
                </View>
                <View style={{ gap: 12, paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.border }}>
                    {image('picture', t('lmc.shellSkin.picture'), t('lmc.shellSkin.pictureHint'), picture, setPicture)}
                    {picture ? (
                        <>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
                                <Slider testID="shell-skin-opacity" label={t('lmc.shellSkin.pictureOpacity')} value={wanted} range={SHELL_SKIN_LIMITS.backgroundOpacity} step={0.01} format={percent} onChange={(backgroundOpacity) => change({ backgroundOpacity })} />
                                <Slider testID="shell-skin-scrim" label={t('lmc.shellSkin.scrim')} value={config.readabilityScrim ?? 0} range={SHELL_SKIN_LIMITS.readabilityScrim} step={0.01} format={percent} onChange={(readabilityScrim) => change({ readabilityScrim })} />
                            </View>
                            {shown < wanted ? <Text testID="shell-skin-opacity-note" style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.shellSkin.opacityLowered', { value: percent(shown) })}</Text> : null}
                        </>
                    ) : null}
                    {image('sticker', t('lmc.shellSkin.sticker'), t('lmc.shellSkin.stickerHint'), sticker, setSticker)}
                    {sticker ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 16 }}>
                            <Slider testID="shell-skin-sticker-size" label={t('lmc.shellSkin.stickerSize')} value={config.cornerStickerSize ?? SHELL_SKIN_LIMITS.stickerSize.fallback} range={SHELL_SKIN_LIMITS.stickerSize} step={1} format={(value) => `${Math.round(value)} px`} onChange={(cornerStickerSize) => change({ cornerStickerSize: Math.round(cornerStickerSize) })} />
                            <MissionSegmented<ShellSkinStickerPosition> testID="shell-skin-sticker-position" fit value={config.cornerStickerPosition ?? 'bottom-right'} onChange={(cornerStickerPosition) => change({ cornerStickerPosition })} options={[{ value: 'top-right', label: t('lmc.shellSkin.topRight') }, { value: 'bottom-right', label: t('lmc.shellSkin.bottomRight') }]} />
                        </View>
                    ) : null}
                </View>
            </ScrollView>
            <View style={{ gap: 10, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                {error ? <MissionNotice testID="shell-skin-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                    {issues.length > 0 ? <Text testID="shell-skin-blocked" style={{ flex: 1, minWidth: 160, ...uiFont.caption, color: theme.colors.textDestructive, ...Typography.default() }}>{t('lmc.shellSkin.blocked')}</Text> : null}
                    <MissionButton label={t('common.cancel')} disabled={busy} onPress={() => onClose?.()} />
                    <MissionButton testID="shell-skin-submit" kind="primary" label={t('lmc.shellSkin.submit')} busy={busy} disabled={blocked} onPress={() => void submit()} />
                </View>
            </View>
        </UtilityDialog>
    );
});

export function openShellSkinCreator(): void {
    Modal.show({ component: ShellSkinCreatorDialog, props: {}, blurBackdrop: true });
}
