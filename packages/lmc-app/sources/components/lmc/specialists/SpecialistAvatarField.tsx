/** A specialist's pictures, the small portrait and the badge poster: chosen from this computer, stored at once, worn when the form is saved. */
import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useBriefingAssetUrl } from '@/sync/apiBriefings';
import { SPECIALIST_LIMITS, uploadSpecialistAvatar } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton } from '../missionUi';
import { specialistIcon } from './specialistIcons';
import { specialistErrorText, type SpecialistForm } from './specialistsModel';

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const SIZE = 64;
/** The poster is previewed in the shape it is printed in. */
const POSTER = { width: 60, height: 80 };

const readDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
});

interface PictureFieldProps {
    form: SpecialistForm;
    onChange: (patch: Partial<Pick<SpecialistForm, 'avatarFile' | 'avatarUrl' | 'posterFile' | 'posterUrl'>>) => void;
    onBusy: (busy: boolean) => void;
}

/** The square one, shown wherever the specialist appears small. */
export const SpecialistAvatarField = (props: PictureFieldProps) => <PictureField kind="avatar" {...props} />;
/** The optional 3:4 one, which fills the front of the full badge and is used nowhere else. */
export const SpecialistPosterField = (props: PictureFieldProps) => <PictureField kind="poster" {...props} />;

function PictureField({ kind, form, onChange, onBusy }: PictureFieldProps & { kind: 'avatar' | 'poster' }) {
    const poster = kind === 'poster';
    const box = poster ? POSTER : { width: SIZE, height: SIZE };
    const label = poster ? t('lmc.specialists.poster') : t('lmc.specialists.avatar');
    const uploadLabel = poster ? t('lmc.specialists.posterUpload') : t('lmc.specialists.avatarUpload');
    const wear = (file: string | null, url: string | null) => onChange(poster ? { posterFile: file, posterUrl: url } : { avatarFile: file, avatarUrl: url });
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const input = React.useRef<HTMLInputElement | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    /** Shown from the file itself while the upload is under way. */
    const [local, setLocal] = React.useState<string | null>(null);
    const stored = useBriefingAssetUrl(poster ? form.posterUrl : form.avatarUrl);
    const shown = local ?? stored;

    const choose = async (file: File | undefined) => {
        if (!file || busy) return;
        if (!TYPES.includes(file.type)) { setError(t('lmc.specialists.errAvatarType')); return; }
        if (file.size > SPECIALIST_LIMITS.avatarBytes) { setError(t('lmc.specialists.errAvatarSize')); return; }
        setBusy(true);
        onBusy(true);
        setError(null);
        try {
            const dataUrl = await readDataUrl(file);
            setLocal(dataUrl);
            const { avatarFile, avatarUrl } = await uploadSpecialistAvatar(dataUrl);
            wear(avatarFile, avatarUrl);
        } catch (failure) {
            setLocal(null);
            setError(specialistErrorText(failure));
        }
        setBusy(false);
        onBusy(false);
    };

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View testID={`specialist-${kind}-preview`} style={{ ...box, borderRadius: poster ? uiRadius.control : SIZE / 2, overflow: 'hidden', flexShrink: 0, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                {shown ? <Image source={{ uri: shown }} accessibilityLabel={label} resizeMode="cover" style={{ ...box, opacity: busy ? 0.5 : 1 }} /> : <Ionicons name={poster ? 'id-card-outline' : specialistIcon(form.icon)} size={26} color={colors.brandInk} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
                {Platform.OS === 'web' ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <input ref={input} data-testid={`specialist-${kind}-input`} type="file" accept={TYPES.join(',')} aria-label={uploadLabel} style={{ display: 'none' }}
                            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void choose(file); }} />
                        <MissionButton testID={`specialist-${kind}-upload`} icon="image-outline" label={poster && shown ? t('lmc.specialists.posterReplace') : uploadLabel} busy={busy} disabled={busy} onPress={() => input.current?.click()} />
                        {shown ? <MissionButton testID={`specialist-${kind}-remove`} label={t('lmc.specialists.avatarRemove')} disabled={busy} onPress={() => { setLocal(null); setError(null); wear(null, null); }} /> : null}
                    </View>
                ) : null}
                <Text testID={error ? `specialist-${kind}-error` : undefined} style={{ ...uiFont.caption, color: error ? theme.colors.status.error : theme.colors.textSecondary, ...Typography.default() }}>
                    {error ?? (Platform.OS === 'web' ? (poster ? t('lmc.specialists.posterHint') : t('lmc.specialists.avatarHint')) : t('lmc.specialists.avatarWebOnly'))}
                </Text>
            </View>
        </View>
    );
}
