import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle, Defs, Ellipse, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';

interface SquirclePalette {
    bgLight: string;
    bgDark: string;
    gradientLight?: string;
    gradientDark?: string;
    borderLight?: string;
    borderDark?: string;
    fgLight: string;
    fgDark: string;
    solid?: boolean;
}

const FALLBACK_PALETTES: readonly SquirclePalette[] = [
    {
        bgLight: '#EFF6FF',
        bgDark: 'rgba(59, 130, 246, 0.18)',
        gradientLight: 'linear-gradient(145deg, #EFF6FF 0%, #DBEAFE 100%)',
        borderLight: 'rgba(37, 99, 235, 0.14)',
        borderDark: 'rgba(96, 165, 250, 0.24)',
        fgLight: '#2563EB',
        fgDark: '#93C5FD',
    },
    {
        bgLight: '#F5F3FF',
        bgDark: 'rgba(139, 92, 246, 0.18)',
        gradientLight: 'linear-gradient(145deg, #F5F3FF 0%, #EDE9FE 100%)',
        borderLight: 'rgba(124, 58, 237, 0.14)',
        borderDark: 'rgba(167, 139, 250, 0.24)',
        fgLight: '#7C3AED',
        fgDark: '#C4B5FD',
    },
    {
        bgLight: '#ECFDF5',
        bgDark: 'rgba(16, 185, 129, 0.17)',
        gradientLight: 'linear-gradient(145deg, #ECFDF5 0%, #D1FAE5 100%)',
        borderLight: 'rgba(5, 150, 105, 0.15)',
        borderDark: 'rgba(52, 211, 153, 0.24)',
        fgLight: '#059669',
        fgDark: '#6EE7B7',
    },
    {
        bgLight: '#FFF7ED',
        bgDark: 'rgba(249, 115, 22, 0.17)',
        gradientLight: 'linear-gradient(145deg, #FFF7ED 0%, #FFEDD5 100%)',
        borderLight: 'rgba(234, 88, 12, 0.15)',
        borderDark: 'rgba(251, 146, 60, 0.24)',
        fgLight: '#EA580C',
        fgDark: '#FDBA74',
    },
    {
        bgLight: '#F0F9FF',
        bgDark: 'rgba(14, 165, 233, 0.17)',
        gradientLight: 'linear-gradient(145deg, #F0F9FF 0%, #E0F2FE 100%)',
        borderLight: 'rgba(2, 132, 199, 0.15)',
        borderDark: 'rgba(56, 189, 248, 0.24)',
        fgLight: '#0284C7',
        fgDark: '#7DD3FC',
    },
    {
        bgLight: '#F8FAFC',
        bgDark: 'rgba(148, 163, 184, 0.15)',
        gradientLight: 'linear-gradient(145deg, #F8FAFC 0%, #F1F5F9 100%)',
        borderLight: 'rgba(15, 23, 42, 0.10)',
        borderDark: 'rgba(203, 213, 225, 0.20)',
        fgLight: '#334155',
        fgDark: '#CBD5E1',
    },
];

function hashString(input: string): number {
    let h = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
}

function resolveBrandKey(item: Pick<MarketplaceItemView, 'id' | 'kind' | 'name' | 'nameEn' | 'mcp'>): string {
    const id = item.id.toLowerCase();
    const server = (item.mcp?.serverName ?? '').toLowerCase();
    const hay = `${id} ${server} ${item.nameEn.toLowerCase()}`;

    if (id === 'lmc' || server === 'lmc') return 'lmc';
    if (id === 'nowledge-mem' || server === 'nowledge-mem' || hay.includes('nowledge')) return 'nowledge-mem';
    if (id === 'yulor-browser' || server === 'yulor-browser' || hay.includes('chrome-bridge')) return 'yulor-browser';
    if (id === 'yulor-desktop' || server === 'yulor-desktop') return 'yulor-desktop';
    if (id === 'figma' || server === 'figma' || hay.includes('figma')) return 'figma';
    if (id === 'github' || server === 'github' || hay.includes('github')) return 'github';
    if (id === 'dingtalk-docs' || server === 'dingtalk-docs') return 'dingtalk-docs';
    if (id === 'dingtalk-sheets' || server === 'dingtalk-sheets') return 'dingtalk-sheets';
    if (id === 'dingtalk-ai-table' || server === 'dingtalk-ai-table' || hay.includes('dingtalk')) return 'dingtalk-ai-table';
    if (id === 'yunxiao' || server === 'yunxiao' || hay.includes('yunxiao')) return 'yunxiao';
    if (id === 'sentry' || server === 'sentry' || hay.includes('sentry')) return 'sentry';
    if (id === 'sql-readonly' || hay.includes('mysql') || hay.includes('postgres') || hay.includes('sql')) return 'sql';
    if (id === 'playwright-e2e' || hay.includes('playwright')) return 'playwright';
    if (id === 'context7' || hay.includes('context7')) return 'context7';
    if (id === 'fetch' || server === 'fetch') return 'fetch';
    if (id === 'apifox-openapi' || hay.includes('openapi') || hay.includes('apifox')) return 'openapi';
    if (id === 'image-gen' || hay.includes('image-gen')) return 'image-gen';
    if (item.kind === 'workflow') return 'workflow';
    if (item.kind === 'context') return 'context';
    if (item.kind === 'skill') return 'skill';
    return 'generic';
}

function resolveSurfaceStyle(brandKey: string, item: Pick<MarketplaceItemView, 'id' | 'kind'>, dark: boolean): {
    bg: string;
    gradient?: string;
    border?: string;
    fg: string;
    solid: boolean;
} {
    switch (brandKey) {
        case 'lmc':
            return {
                bg: '#0F172A',
                gradient: 'linear-gradient(145deg, #1E293B 0%, #0F172A 100%)',
                border: dark ? 'rgba(255,255,255,0.12)' : undefined,
                fg: '#FFFFFF',
                solid: true,
            };
        case 'nowledge-mem':
            return {
                bg: '#161A24',
                gradient: 'linear-gradient(145deg, #222736 0%, #14171F 100%)',
                border: dark ? 'rgba(255,255,255,0.12)' : undefined,
                fg: '#F8FAFC',
                solid: true,
            };
        case 'yulor-browser':
            return {
                bg: '#2563EB',
                gradient: 'linear-gradient(145deg, #3B82F6 0%, #1D4ED8 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'yulor-desktop':
            return {
                bg: dark ? '#1E2430' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.09)',
                fg: dark ? '#F8FAFC' : '#111827',
                solid: false,
            };
        case 'figma':
            return {
                bg: dark ? '#1E2230' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.09)',
                fg: '#111827',
                solid: false,
            };
        case 'github':
            return {
                bg: dark ? '#1C212C' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.09)',
                fg: dark ? '#F8FAFC' : '#111827',
                solid: false,
            };
        case 'dingtalk-docs':
            return {
                bg: '#0066FF',
                gradient: 'linear-gradient(145deg, #2B8CFF 0%, #0066FF 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'dingtalk-sheets':
            return {
                bg: '#059669',
                gradient: 'linear-gradient(145deg, #10B981 0%, #059669 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'dingtalk-ai-table':
            return {
                bg: '#0D9488',
                gradient: 'linear-gradient(145deg, #14B8A6 0%, #0F766E 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'yunxiao':
            return {
                bg: '#4338CA',
                gradient: 'linear-gradient(145deg, #6366F1 0%, #3730A3 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'sentry':
            return {
                bg: '#2E254D',
                gradient: 'linear-gradient(145deg, #3E3366 0%, #231C3D 100%)',
                border: dark ? 'rgba(255,255,255,0.11)' : undefined,
                fg: '#F8FAFC',
                solid: true,
            };
        case 'sql':
            return {
                bg: dark ? 'rgba(20, 184, 166, 0.16)' : '#F0FDFA',
                gradient: dark ? undefined : 'linear-gradient(145deg, #F0FDFA 0%, #CCFBF1 100%)',
                border: dark ? 'rgba(45, 212, 191, 0.24)' : 'rgba(13, 148, 136, 0.16)',
                fg: dark ? '#5EEAD4' : '#0F766E',
                solid: false,
            };
        case 'playwright':
            return {
                bg: dark ? 'rgba(16, 185, 129, 0.16)' : '#ECFDF5',
                gradient: dark ? undefined : 'linear-gradient(145deg, #ECFDF5 0%, #D1FAE5 100%)',
                border: dark ? 'rgba(52, 211, 153, 0.24)' : 'rgba(5, 150, 105, 0.16)',
                fg: dark ? '#6EE7B7' : '#047857',
                solid: false,
            };
        case 'context7':
            return {
                bg: '#111827',
                gradient: 'linear-gradient(145deg, #27272A 0%, #09090B 100%)',
                border: dark ? 'rgba(255,255,255,0.14)' : undefined,
                fg: '#FFFFFF',
                solid: true,
            };
        case 'fetch':
            return {
                bg: '#0284C7',
                gradient: 'linear-gradient(145deg, #38BDF8 0%, #0284C7 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'openapi':
            return {
                bg: '#EA580C',
                gradient: 'linear-gradient(145deg, #FB923C 0%, #EA580C 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'image-gen':
            return {
                bg: '#9333EA',
                gradient: 'linear-gradient(145deg, #EC4899 0%, #7C3AED 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'workflow': {
            const variant = hashString(item.id) % 3;
            if (variant === 0) {
                return {
                    bg: '#111827',
                    gradient: 'linear-gradient(145deg, #1E293B 0%, #0F172A 100%)',
                    border: dark ? 'rgba(255,255,255,0.14)' : undefined,
                    fg: '#FFFFFF',
                    solid: true,
                };
            }
            if (variant === 1) {
                return {
                    bg: '#4F46E5',
                    gradient: 'linear-gradient(145deg, #6366F1 0%, #4338CA 100%)',
                    fg: '#FFFFFF',
                    solid: true,
                };
            }
            return {
                bg: '#0F766E',
                gradient: 'linear-gradient(145deg, #14B8A6 0%, #0F766E 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        }
        case 'context':
            return {
                bg: dark ? 'rgba(148, 163, 184, 0.14)' : '#F8FAFC',
                gradient: dark ? undefined : 'linear-gradient(145deg, #F8FAFC 0%, #EEF2F6 100%)',
                border: dark ? 'rgba(203, 213, 225, 0.18)' : 'rgba(15, 23, 42, 0.09)',
                fg: dark ? '#E2E8F0' : '#334155',
                solid: false,
            };
        default: {
            const p = FALLBACK_PALETTES[hashString(item.id) % FALLBACK_PALETTES.length];
            return {
                bg: dark ? p.bgDark : p.bgLight,
                gradient: dark ? p.gradientDark : p.gradientLight,
                border: dark ? p.borderDark : p.borderLight,
                fg: dark ? p.fgDark : p.fgLight,
                solid: false,
            };
        }
    }
}

export const MarketplaceSquircleIcon = React.memo(function MarketplaceSquircleIcon({
    item,
    size = 44,
}: {
    item: Pick<MarketplaceItemView, 'id' | 'kind' | 'name' | 'nameEn' | 'icon' | 'mcp'>;
    size?: number;
}) {
    const { theme } = useUnistyles();
    const dark = theme.dark;
    const brandKey = resolveBrandKey(item);
    const surface = resolveSurfaceStyle(brandKey, item, dark);
    const radius = Math.round(size * 0.275);
    const glyphSize = Math.round(size * 0.52);

    const webStyle = Platform.OS === 'web'
        ? ({
            ...(surface.gradient ? { backgroundImage: surface.gradient } : {}),
            boxShadow: surface.solid
                ? (dark
                    ? '0 2px 6px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.14)'
                    : '0 1px 3px rgba(15,23,42,0.14), inset 0 1px 0 rgba(255,255,255,0.18)')
                : (dark
                    ? '0 1px 2px rgba(0,0,0,0.28)'
                    : '0 1px 2px rgba(15,23,42,0.045)'),
        } as any)
        : undefined;

    const renderGlyph = () => {
        switch (brandKey) {
            case 'lmc':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Defs>
                            <LinearGradient id="yulorMark" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
                                <Stop offset="0" stopColor="#93C5FD" />
                                <Stop offset="1" stopColor="#3B82F6" />
                            </LinearGradient>
                        </Defs>
                        <Path
                            d="M12 3.2L14.2 9.4L20.4 11.6L14.2 13.8L12 20L9.8 13.8L3.6 11.6L9.8 9.4L12 3.2Z"
                            fill="url(#yulorMark)"
                        />
                    </Svg>
                );
            case 'nowledge-mem':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="4.5" y="4" width="13" height="16" rx="2.5" fill="#F8FAFC" />
                        <Path d="M7.5 8.5h7M7.5 11.8h5.2M7.5 15h3.5" stroke="#334155" strokeWidth="1.65" strokeLinecap="round" />
                        <Path d="M14.2 17.5L19.4 12.3" stroke="#EA580C" strokeWidth="2.2" strokeLinecap="round" />
                    </Svg>
                );
            case 'yulor-browser':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Circle cx="12" cy="12" r="8.2" stroke="#FFFFFF" strokeWidth="1.7" />
                        <Ellipse cx="12" cy="12" rx="3.8" ry="8.2" stroke="#FFFFFF" strokeWidth="1.65" />
                        <Path d="M4.2 9.2h15.6M4.2 14.8h15.6" stroke="#FFFFFF" strokeWidth="1.65" />
                    </Svg>
                );
            case 'yulor-desktop':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize + 2} height={glyphSize + 2} fill="none">
                        <Rect x="3.2" y="4.5" width="17.6" height="12.8" rx="3.2" stroke={surface.fg} strokeWidth="1.8" />
                        <Path
                            d="M13.5 13.2L19.5 15.8L16.3 17L15.1 20.2L13.5 13.2Z"
                            fill={surface.fg}
                            stroke={surface.fg}
                            strokeWidth="1.2"
                            strokeLinejoin="round"
                        />
                    </Svg>
                );
            case 'figma':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize + 2} height={glyphSize + 2} fill="none">
                        <Path d="M9 12a3 3 0 0 1 3-3v6a3 3 0 0 1-3-3Z" fill="#A259FF" />
                        <Path d="M9 6a3 3 0 0 1 3-3v6a3 3 0 0 1-3-3Z" fill="#F24E1E" />
                        <Path d="M12 3h3a3 3 0 0 1 0 6h-3V3Z" fill="#FF7262" />
                        <Path d="M12 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0Z" fill="#1ABCFE" />
                        <Path d="M9 18a3 3 0 0 1 3-3v3a3 3 0 0 1-3 0Z" fill="#0ACF83" />
                    </Svg>
                );
            case 'github':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize + 2} height={glyphSize + 2} fill={surface.fg}>
                        <Path
                            fillRule="evenodd"
                            clipRule="evenodd"
                            d="M12 2.5C6.75 2.5 2.5 6.76 2.5 12.02c0 4.21 2.72 7.78 6.5 9.04.47.09.65-.21.65-.46 0-.22-.01-.97-.01-1.76-2.64.57-3.2-1.12-3.2-1.12-.43-1.1-1.06-1.39-1.06-1.39-.86-.59.07-.58.07-.58.95.07 1.46.98 1.46.98.85 1.45 2.22 1.03 2.76.79.09-.61.33-1.03.6-1.27-2.11-.24-4.33-1.06-4.33-4.7 0-1.04.37-1.89.98-2.55-.1-.24-.43-1.21.09-2.52 0 0 .8-.26 2.61.97a9.06 9.06 0 0 1 4.76 0c1.81-1.23 2.61-.97 2.61-.97.52 1.31.19 2.28.09 2.52.61.66.98 1.51.98 2.55 0 3.65-2.22 4.46-4.34 4.69.34.3.64.88.64 1.77 0 1.28-.01 2.31-.01 2.62 0 .25.17.55.65.46A9.52 9.52 0 0 0 21.5 12.02C21.5 6.76 17.25 2.5 12 2.5Z"
                        />
                    </Svg>
                );
            case 'dingtalk-docs':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="5" y="4" width="14" height="16" rx="3" fill="#FFFFFF" fillOpacity="0.96" />
                        <Path d="M8.5 9h7M8.5 12.2h7M8.5 15.4h4.5" stroke="#0066FF" strokeWidth="1.75" strokeLinecap="round" />
                    </Svg>
                );
            case 'dingtalk-sheets':
            case 'dingtalk-ai-table':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="4.5" y="5" width="15" height="14" rx="2.6" stroke="#FFFFFF" strokeWidth="1.8" />
                        <Path d="M4.5 9.8h15M10 9.8V19" stroke="#FFFFFF" strokeWidth="1.7" />
                    </Svg>
                );
            case 'yunxiao':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Circle cx="7" cy="6.5" r="2.2" stroke="#FFFFFF" strokeWidth="1.8" />
                        <Circle cx="7" cy="17.5" r="2.2" stroke="#FFFFFF" strokeWidth="1.8" />
                        <Circle cx="17" cy="12" r="2.2" stroke="#FFFFFF" strokeWidth="1.8" />
                        <Path d="M7 8.7v6.6M9.2 7.2c3.2.8 4.4 2.2 5.6 3.7" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
                    </Svg>
                );
            case 'sentry':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M12.9 4.8a1 1 0 0 0-1.8 0L4.4 16.5a1 1 0 0 0 .9 1.5h2.6a7.2 7.2 0 0 1 7.2-7.2" stroke="#F8FAFC" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
                        <Path d="M11.6 18h7.1a1 1 0 0 0 .9-1.5l-3.7-6.4" stroke="#F8FAFC" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                );
            case 'sql':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Ellipse cx="12" cy="6.5" rx="6.5" ry="2.6" stroke={surface.fg} strokeWidth="1.75" />
                        <Path d="M5.5 6.5v5c0 1.44 2.91 2.6 6.5 2.6s6.5-1.16 6.5-2.6v-5" stroke={surface.fg} strokeWidth="1.75" />
                        <Path d="M5.5 11.5v5c0 1.44 2.91 2.6 6.5 2.6s6.5-1.16 6.5-2.6v-5" stroke={surface.fg} strokeWidth="1.75" />
                    </Svg>
                );
            case 'playwright':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M8.5 6.2l10 5.8-10 5.8V6.2z" fill={surface.fg} fillOpacity="0.18" stroke={surface.fg} strokeWidth="1.8" strokeLinejoin="round" />
                    </Svg>
                );
            case 'context7':
                return (
                    <Text style={{ color: '#FFFFFF', fontSize: Math.round(size * 0.31), lineHeight: Math.round(size * 0.36), letterSpacing: -0.4, ...Typography.default('semiBold') }}>
                        C7
                    </Text>
                );
            case 'fetch':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M12 4.5v10.5m0 0l-4-4m4 4l4-4" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                        <Path d="M5 17.5v1a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-1" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
                    </Svg>
                );
            case 'openapi':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M8.5 7.5L4.5 12l4 4.5M15.5 7.5l4 4.5-4 4.5M13.5 6l-3 12" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                );
            case 'image-gen':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="4.5" y="5" width="15" height="14" rx="2.8" stroke="#FFFFFF" strokeWidth="1.75" />
                        <Circle cx="9.2" cy="9.5" r="1.4" fill="#FFFFFF" />
                        <Path d="M5.5 16.5l4.2-4.2 3 3 2.5-2.5 3.3 3.7" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                );
            case 'workflow':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M13 3.5L5.8 13h5.8L11 20.5L18.2 11h-5.8L13 3.5z" stroke="#FFFFFF" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                );
            case 'context':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M6 7.2h12M6 12h12M6 16.8h7.5" stroke={surface.fg} strokeWidth="1.8" strokeLinecap="round" />
                        <Circle cx="17.2" cy="16.8" r="1.6" fill={dark ? '#60A5FA' : '#2563EB'} />
                    </Svg>
                );
            default: {
                const fallbackIcon = (item.icon || (item.kind === 'skill' ? 'sparkles-outline' : 'extension-puzzle-outline')) as keyof typeof Ionicons.glyphMap;
                return <Ionicons name={fallbackIcon} size={glyphSize} color={surface.fg} />;
            }
        }
    };

    return (
        <View
            style={[
                {
                    width: size,
                    height: size,
                    borderRadius: radius,
                    backgroundColor: surface.bg,
                    borderWidth: surface.border ? 1 : 0,
                    borderColor: surface.border ?? 'transparent',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    overflow: 'hidden',
                },
                webStyle,
            ]}
        >
            {renderGlyph()}
        </View>
    );
});
