import React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SvgXml } from 'react-native-svg';
import { themeIcons, type SetiTheme } from '@peoplesgrocers/seti-ui-file-icons';
import { useUnistyles } from 'react-native-unistyles';

interface FileIconProps {
    fileName: string;
    size?: number;
}

const lightColorTheme: SetiTheme = {
    blue: '#268bd2',
    grey: '#6b7280',
    'grey-light': '#9ca3af',
    green: '#059669',
    orange: '#d97706',
    pink: '#db2777',
    purple: '#7c3aed',
    red: '#dc2626',
    white: '#374151',
    yellow: '#eab308',
    ignore: '#9ca3af',
};

const darkColorTheme: SetiTheme = {
    blue: '#268bd2',
    grey: '#eee',
    'grey-light': '#839496',
    green: '#4bae4f',
    orange: '#cb4b16',
    pink: '#d33682',
    purple: '#6c71c4',
    red: '#dc322f',
    white: '#fdf6e3',
    yellow: '#ffcb29',
    ignore: '#586e75',
};

type CustomIconSpec = {
    icon: keyof typeof Ionicons.glyphMap;
    lightColor: string;
    darkColor: string;
};

const ARCHIVE_SPEC: CustomIconSpec = { icon: 'archive-outline', lightColor: '#d97706', darkColor: '#f59e0b' };
const PDF_SPEC: CustomIconSpec = { icon: 'document-text-outline', lightColor: '#dc2626', darkColor: '#f87171' };
const WORD_SPEC: CustomIconSpec = { icon: 'document-text-outline', lightColor: '#2563eb', darkColor: '#60a5fa' };
const SHEET_SPEC: CustomIconSpec = { icon: 'grid-outline', lightColor: '#059669', darkColor: '#34d399' };
const SLIDE_SPEC: CustomIconSpec = { icon: 'easel-outline', lightColor: '#ea580c', darkColor: '#fb923c' };
const IMAGE_SPEC: CustomIconSpec = { icon: 'image-outline', lightColor: '#0284c7', darkColor: '#38bdf8' };
const VIDEO_SPEC: CustomIconSpec = { icon: 'videocam-outline', lightColor: '#7c3aed', darkColor: '#a78bfa' };
const AUDIO_SPEC: CustomIconSpec = { icon: 'musical-notes-outline', lightColor: '#db2777', darkColor: '#f472b6' };
const PACKAGE_SPEC: CustomIconSpec = { icon: 'cube-outline', lightColor: '#4f46e5', darkColor: '#818cf8' };
const DATABASE_SPEC: CustomIconSpec = { icon: 'server-outline', lightColor: '#0d9488', darkColor: '#2dd4bf' };
const TEXT_SPEC: CustomIconSpec = { icon: 'reader-outline', lightColor: '#4b5563', darkColor: '#9ca3af' };
const GENERIC_SPEC: CustomIconSpec = { icon: 'document-outline', lightColor: '#6b7280', darkColor: '#9ca3af' };

const EXTENSION_ICON_MAP: Record<string, CustomIconSpec> = {
    // Archives
    rar: ARCHIVE_SPEC, zip: ARCHIVE_SPEC, '7z': ARCHIVE_SPEC, tar: ARCHIVE_SPEC,
    gz: ARCHIVE_SPEC, tgz: ARCHIVE_SPEC, bz2: ARCHIVE_SPEC, xz: ARCHIVE_SPEC,
    zst: ARCHIVE_SPEC, cab: ARCHIVE_SPEC,
    // PDF & Office
    pdf: PDF_SPEC,
    doc: WORD_SPEC, docx: WORD_SPEC, rtf: WORD_SPEC, odt: WORD_SPEC, pages: WORD_SPEC,
    xls: SHEET_SPEC, xlsx: SHEET_SPEC, csv: SHEET_SPEC, tsv: SHEET_SPEC, ods: SHEET_SPEC, numbers: SHEET_SPEC,
    ppt: SLIDE_SPEC, pptx: SLIDE_SPEC, odp: SLIDE_SPEC, key: SLIDE_SPEC,
    // Images & Design
    png: IMAGE_SPEC, jpg: IMAGE_SPEC, jpeg: IMAGE_SPEC, gif: IMAGE_SPEC, webp: IMAGE_SPEC,
    avif: IMAGE_SPEC, bmp: IMAGE_SPEC, ico: IMAGE_SPEC, heic: IMAGE_SPEC, heif: IMAGE_SPEC,
    tif: IMAGE_SPEC, tiff: IMAGE_SPEC, psd: IMAGE_SPEC, ai: IMAGE_SPEC, sketch: IMAGE_SPEC, fig: IMAGE_SPEC,
    // Video & Audio
    mp4: VIDEO_SPEC, mov: VIDEO_SPEC, mkv: VIDEO_SPEC, webm: VIDEO_SPEC, avi: VIDEO_SPEC,
    flv: VIDEO_SPEC, wmv: VIDEO_SPEC, m4v: VIDEO_SPEC,
    mp3: AUDIO_SPEC, wav: AUDIO_SPEC, flac: AUDIO_SPEC, aac: AUDIO_SPEC, ogg: AUDIO_SPEC,
    m4a: AUDIO_SPEC, wma: AUDIO_SPEC,
    // Installers & Disk Images
    dmg: PACKAGE_SPEC, pkg: PACKAGE_SPEC, exe: PACKAGE_SPEC, msi: PACKAGE_SPEC,
    apk: PACKAGE_SPEC, ipa: PACKAGE_SPEC, iso: PACKAGE_SPEC, deb: PACKAGE_SPEC,
    rpm: PACKAGE_SPEC, appimage: PACKAGE_SPEC,
    // Databases
    db: DATABASE_SPEC, sqlite: DATABASE_SPEC, sqlite3: DATABASE_SPEC, mdb: DATABASE_SPEC,
    // Plain text / Logs / Ebooks
    txt: TEXT_SPEC, log: TEXT_SPEC, epub: TEXT_SPEC, mobi: TEXT_SPEC,
};

export function resolveCustomFileIcon(fileName: string): CustomIconSpec | null {
    const clean = fileName.trim().toLowerCase();
    if (!clean) return GENERIC_SPEC;
    const base = clean.split(/[\\/]/).pop() ?? clean;
    if (base.endsWith('.tar.gz') || base.endsWith('.tar.bz2') || base.endsWith('.tar.xz') || base.endsWith('.tar.zst')) {
        return ARCHIVE_SPEC;
    }
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return null;
    const ext = base.slice(dot + 1);
    return EXTENSION_ICON_MAP[ext] ?? null;
}

export const FileIcon: React.FC<FileIconProps> = ({
    fileName,
    size = 24,
}) => {
    const { theme } = useUnistyles();
    const custom = resolveCustomFileIcon(fileName);
    if (custom) {
        return (
            <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons
                    name={custom.icon}
                    size={Math.max(12, Math.round(size * 0.88))}
                    color={theme.dark ? custom.darkColor : custom.lightColor}
                />
            </View>
        );
    }

    const colorTheme = theme.dark ? darkColorTheme : lightColorTheme;
    const themedGetIcon = themeIcons(colorTheme);
    const iconData = themedGetIcon(fileName);

    if (!iconData?.svg || !iconData.svg.trim()) {
        return (
            <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons
                    name={GENERIC_SPEC.icon}
                    size={Math.max(12, Math.round(size * 0.88))}
                    color={theme.dark ? GENERIC_SPEC.darkColor : GENERIC_SPEC.lightColor}
                />
            </View>
        );
    }

    return (
        <View style={{ width: size, height: size }}>
            <SvgXml
                xml={iconData.svg}
                width={size}
                height={size}
                fill={iconData.color}
            />
        </View>
    );
};

export default FileIcon;
