import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uploadBriefingAsset } from '@/sync/apiBriefings';
import { BRIEFING_IMAGE_MIMES, briefingImageProblem } from '@/utils/lmc/briefingsViewModel';
import { isWeb, isZh, useLoungePalette, webStyle } from './loungeTheme';

export function Label({ text }: { text: string }) {
    const c = useLoungePalette();
    return <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...Typography.default('semiBold') }}>{text}</Text>;
}

export function Input({ label, value, onChange, max, flex, lines, mono, testID, placeholder }: { label: string; value: string; onChange: (value: string) => void; max: number; flex?: number; lines?: number; mono?: boolean; testID?: string; placeholder?: string }) {
    const c = useLoungePalette();
    return (
        <TextInput testID={testID} accessibilityLabel={label} placeholder={placeholder ?? (flex ? label : undefined)} placeholderTextColor={c.mute} value={value} onChangeText={onChange} maxLength={max} multiline={Boolean(lines)} numberOfLines={lines}
            style={[{ flex, minWidth: 0, width: flex ? undefined : '100%', minHeight: lines ? lines * 22 + 20 : 40, borderRadius: 10, borderWidth: 1, borderColor: c.line, paddingHorizontal: 12, paddingVertical: lines ? 10 : 0, fontSize: mono ? 12 : 14, lineHeight: lines ? (mono ? 18 : 22) : undefined, color: c.ink, backgroundColor: c.paper, textAlignVertical: lines ? 'top' : 'center', ...(mono ? Typography.mono() : Typography.default()) }, webStyle({ outlineColor: c.sub })]} />
    );
}

export function Field({ label, ...input }: { label: string; value: string; onChange: (value: string) => void; max: number; testID: string; placeholder?: string }) {
    return <View style={{ flex: 1, minWidth: 0, gap: 6 }}><Label text={label} /><Input label={label} {...input} /></View>;
}

/** Lets someone choose a picture and puts it on the server. */
export function useImageUpload({ onDone, onError }: { onDone: (asset: { filename: string; url: string }) => void; onError: (message: string) => void }) {
    const zh = isZh();
    const [uploading, setUploading] = React.useState(false);
    const pick = () => {
        if (!isWeb) { onError(zh ? '请在网页版上传图片' : 'Upload pictures from the web app'); return; }
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = BRIEFING_IMAGE_MIMES.join(',');
        input.onchange = () => {
            const picked = input.files?.[0];
            if (!picked) return;
            const problem = briefingImageProblem(picked);
            if (problem) { onError(problem === 'type' ? (zh ? '仅支持 PNG、JPG 或 WebP' : 'Use a PNG, JPG or WebP') : (zh ? '图片不能超过 12 MB' : 'Pictures can be up to 12 MB')); return; }
            setUploading(true);
            const reader = new FileReader();
            const fail = (failure?: unknown) => onError(failure instanceof Error ? failure.message : zh ? '上传失败，请重试' : 'Upload failed. Try again.');
            reader.onerror = () => { setUploading(false); fail(); };
            reader.onload = () => { void uploadBriefingAsset(String(reader.result)).then(onDone, fail).finally(() => setUploading(false)); };
            reader.readAsDataURL(picked);
        };
        input.click();
    };
    return { uploading, pick };
}
