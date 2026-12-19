import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { MutedText, ViewerShell } from './viewerParts';
function size(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
export function AiFallbackView({ name, fileSizeBytes, fill }: { name: string; fileSizeBytes: number; fill: boolean }) { const { theme } = useUnistyles(); return <ViewerShell fill={fill}><section aria-label={name} style={{ padding: 16, border: `1px solid ${theme.colors.divider}`, borderRadius: 10, color: theme.colors.text }}><strong>{name}</strong><MutedText theme={theme}>{size(fileSizeBytes)}</MutedText><MutedText theme={theme}>{t('lmc.filePreview.aiFallback')}</MutedText></section></ViewerShell>; }
