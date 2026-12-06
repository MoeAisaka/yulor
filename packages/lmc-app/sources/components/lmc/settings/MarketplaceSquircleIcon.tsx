import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle, Defs, Ellipse, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import { YulorIcon, type YulorIconName } from '../YulorIcon';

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

function resolveSemanticLucideIcon(item: Pick<MarketplaceItemView, 'id' | 'kind' | 'name' | 'nameEn'>): YulorIconName {
    const hay = `${item.id} ${item.nameEn}`.toLowerCase();
    if (item.kind === 'workflow') {
        if (hay.includes('review')) return 'shield-check';
        if (hay.includes('recap') || hay.includes('report')) return 'file-text';
        if (hay.includes('bug') || hay.includes('triage')) return 'wrench';
        if (hay.includes('browser') || hay.includes('smoke')) return 'globe';
        return 'zap';
    }
    if (item.kind === 'context') {
        if (hay.includes('security') || hay.includes('qa')) return 'shield-check';
        if (hay.includes('ui') || hay.includes('frontend')) return 'layout-grid';
        if (hay.includes('code')) return 'code';
        return 'align-left';
    }
    if (hay.includes('review') || hay.includes('verify') || hay.includes('qa')) return 'shield-check';
    if (hay.includes('ui') || hay.includes('ux') || hay.includes('design')) return 'layout-grid';
    if (hay.includes('spec') || hay.includes('code') || hay.includes('api')) return 'code';
    if (hay.includes('prd') || hay.includes('plan') || hay.includes('office')) return 'file-text';
    if (hay.includes('memory')) return 'layers';
    if (hay.includes('brainstorm')) return 'lightbulb';
    return 'sparkles';
}

function resolveSurfaceStyle(brandKey: string, dark: boolean): {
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
                bg: '#0F172A',
                gradient: 'linear-gradient(145deg, #1E293B 0%, #0B1120 100%)',
                border: dark ? 'rgba(255,255,255,0.12)' : undefined,
                fg: '#FFFFFF',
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
                fg: dark ? '#F8FAFC' : '#0F172A',
                solid: false,
            };
        case 'figma':
            return {
                bg: dark ? '#1E2230' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.09)',
                fg: '#0F172A',
                solid: false,
            };
        case 'github':
            return {
                bg: dark ? '#1C212C' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.09)',
                fg: dark ? '#F8FAFC' : '#0F172A',
                solid: false,
            };
        case 'dingtalk-docs':
            return {
                bg: '#0070FF',
                gradient: 'linear-gradient(145deg, #1D9BF0 0%, #0070FF 100%)',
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
                bg: '#3B28CC',
                gradient: 'linear-gradient(145deg, #4F46E5 0%, #2E1065 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'sentry':
            return {
                bg: '#2A2247',
                gradient: 'linear-gradient(145deg, #362D59 0%, #1F1937 100%)',
                border: dark ? 'rgba(255,255,255,0.12)' : undefined,
                fg: '#FFFFFF',
                solid: true,
            };
        case 'sql':
            return {
                bg: '#0369A1',
                gradient: 'linear-gradient(145deg, #0EA5E9 0%, #0369A1 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'playwright':
            return {
                bg: dark ? '#18241C' : '#F0FDF4',
                gradient: dark ? undefined : 'linear-gradient(145deg, #F0FDF4 0%, #DCFCE7 100%)',
                border: dark ? 'rgba(74, 222, 128, 0.22)' : 'rgba(22, 163, 74, 0.18)',
                fg: '#2EAD33',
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
                bg: '#7C3AED',
                gradient: 'linear-gradient(145deg, #EC4899 0%, #7C3AED 100%)',
                fg: '#FFFFFF',
                solid: true,
            };
        case 'workflow':
            // Option A: crisp monochrome Lucide dark-ink / clean minimal tile
            return {
                bg: dark ? '#1F2430' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.095)',
                fg: dark ? '#F8FAFC' : '#0F172A',
                solid: false,
            };
        case 'context':
        case 'skill':
        default:
            // Option A: restrained Lucide 1.75px monochrome on crisp white/slate hairline squircle
            return {
                bg: dark ? '#1B1F28' : '#FFFFFF',
                border: dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.09)',
                fg: dark ? '#E2E8F0' : '#0F172A',
                solid: false,
            };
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
    const surface = resolveSurfaceStyle(brandKey, dark);
    const radius = Math.round(size * 0.275);
    const glyphSize = Math.round(size * 0.54);

    const webStyle = Platform.OS === 'web'
        ? ({
            ...(surface.gradient ? { backgroundImage: surface.gradient } : {}),
            boxShadow: surface.solid
                ? (dark
                    ? '0 2px 6px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.14)'
                    : '0 2px 5px rgba(15,23,42,0.14), inset 0 1px 0 rgba(255,255,255,0.18)')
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
                            <LinearGradient id="yulorBrandSpark" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
                                <Stop offset="0" stopColor="#93C5FD" />
                                <Stop offset="1" stopColor="#3B82F6" />
                            </LinearGradient>
                        </Defs>
                        <Path
                            d="M12 3.2L14.2 9.4L20.4 11.6L14.2 13.8L12 20L9.8 13.8L3.6 11.6L9.8 9.4L12 3.2Z"
                            fill="url(#yulorBrandSpark)"
                        />
                    </Svg>
                );
            case 'nowledge-mem':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Circle cx="7" cy="8" r="2.2" fill="#60A5FA" />
                        <Circle cx="17" cy="7" r="2.2" fill="#A78BFA" />
                        <Circle cx="12" cy="16.8" r="2.4" fill="#34D399" />
                        <Path
                            d="M8.9 9.1l2.2 5.6M15.4 8.7l-2.4 6M9.2 7.8l5.6-.6"
                            stroke="#FFFFFF"
                            strokeOpacity={0.76}
                            strokeWidth={1.55}
                            strokeLinecap="round"
                        />
                    </Svg>
                );
            case 'yulor-browser':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Circle cx="12" cy="12" r="8.2" stroke="#FFFFFF" strokeWidth={1.7} />
                        <Ellipse cx="12" cy="12" rx="3.8" ry="8.2" stroke="#FFFFFF" strokeWidth={1.65} />
                        <Path d="M4.2 9.2h15.6M4.2 14.8h15.6" stroke="#FFFFFF" strokeWidth={1.65} />
                    </Svg>
                );
            case 'yulor-desktop':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="3.2" y="4.5" width="17.6" height="12.8" rx="3.2" stroke={surface.fg} strokeWidth={1.8} />
                        <Path
                            d="M13.5 13.2L19.5 15.8L16.3 17L15.1 20.2L13.5 13.2Z"
                            fill={surface.fg}
                            stroke={surface.fg}
                            strokeWidth={1.2}
                            strokeLinejoin="round"
                        />
                    </Svg>
                );
            case 'figma':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M9 12a3 3 0 0 1 3-3v6a3 3 0 0 1-3-3Z" fill="#A259FF" />
                        <Path d="M9 6a3 3 0 0 1 3-3v6a3 3 0 0 1-3-3Z" fill="#F24E1E" />
                        <Path d="M12 3h3a3 3 0 0 1 0 6h-3V3Z" fill="#FF7262" />
                        <Path d="M12 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0Z" fill="#1ABCFE" />
                        <Path d="M9 18a3 3 0 0 1 3-3v3a3 3 0 0 1-3 0Z" fill="#0ACF83" />
                    </Svg>
                );
            case 'github':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill={surface.fg}>
                        <Path
                            fillRule="evenodd"
                            clipRule="evenodd"
                            d="M12 2.5C6.75 2.5 2.5 6.76 2.5 12.02c0 4.21 2.72 7.78 6.5 9.04.47.09.65-.21.65-.46 0-.22-.01-.97-.01-1.76-2.64.57-3.2-1.12-3.2-1.12-.43-1.1-1.06-1.39-1.06-1.39-.86-.59.07-.58.07-.58.95.07 1.46.98 1.46.98.85 1.45 2.22 1.03 2.76.79.09-.61.33-1.03.6-1.27-2.11-.24-4.33-1.06-4.33-4.7 0-1.04.37-1.89.98-2.55-.1-.24-.43-1.21.09-2.52 0 0 .8-.26 2.61.97a9.06 9.06 0 0 1 4.76 0c1.81-1.23 2.61-.97 2.61-.97.52 1.31.19 2.28.09 2.52.61.66.98 1.51.98 2.55 0 3.65-2.22 4.46-4.34 4.69.34.3.64.88.64 1.77 0 1.28-.01 2.31-.01 2.62 0 .25.17.55.65.46A9.52 9.52 0 0 0 21.5 12.02C21.5 6.76 17.25 2.5 12 2.5Z"
                        />
                    </Svg>
                );
            case 'dingtalk-docs':
                // DingTalk swallow wing mark
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="#FFFFFF">
                        <Path d="M19.8 6.4c-.3-.5-1-.6-1.9-.3-2.5.9-6.6 2.2-10.7 2.5-.9.1-1.3.8-.9 1.6.9 1.6 2.8 2.8 5.2 3.1l-3.8 1.5c-.7.3-.8 1.1-.2 1.5 1.1.8 2.9 1.3 4.8 1.3l-.9 2.6c-.2.6.5 1.1 1 .7l4.6-3.7c1.9-1.6 3.1-4.1 3.2-7.1 0-1.6-.1-2.9-.4-3.7z" />
                    </Svg>
                );
            case 'dingtalk-sheets':
            case 'dingtalk-ai-table':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="4.5" y="5" width="15" height="14" rx="2.6" stroke="#FFFFFF" strokeWidth={1.8} />
                        <Path d="M4.5 9.8h15M10 9.8V19" stroke="#FFFFFF" strokeWidth={1.7} />
                    </Svg>
                );
            case 'yunxiao':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M5.5 14.5C5.5 10.6 8.4 7.5 12 7.5c2.2 0 4.1 1.1 5.3 2.8" stroke="#A5B4FC" strokeWidth={2.2} strokeLinecap="round" />
                        <Path d="M18.5 9.5c0 3.9-2.9 7-6.5 7-2.2 0-4.1-1.1-5.3-2.8" stroke="#FFFFFF" strokeWidth={2.2} strokeLinecap="round" />
                        <Circle cx="17.5" cy="10.2" r="2.1" fill="#38BDF8" />
                        <Circle cx="6.5" cy="13.8" r="2.1" fill="#FFFFFF" />
                    </Svg>
                );
            case 'sentry':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M13.3 4.6a1.5 1.5 0 0 0-2.6 0L4.1 16a1.5 1.5 0 0 0 1.3 2.25h3.1" stroke="#FFFFFF" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                        <Path d="M13.3 4.6L19.9 16a1.5 1.5 0 0 1-1.3 2.25h-3.6" stroke="#FFFFFF" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                        <Path d="M8.4 9.6a8.6 8.6 0 0 1 6.6 8.65" stroke="#FFFFFF" strokeWidth={2} strokeLinecap="round" />
                        <Path d="M6.4 13.1a4.7 4.7 0 0 1 4.6 5.15" stroke="#FFFFFF" strokeWidth={2} strokeLinecap="round" />
                    </Svg>
                );
            case 'sql':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Ellipse cx="12" cy="6.2" rx="6.5" ry="2.5" fill="#FFFFFF" fillOpacity={0.18} stroke="#FFFFFF" strokeWidth={1.75} />
                        <Path d="M5.5 6.2v5.4c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5V6.2" stroke="#FFFFFF" strokeWidth={1.75} />
                        <Path d="M5.5 11.6v5.4c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-5.4" stroke="#FFFFFF" strokeWidth={1.75} />
                    </Svg>
                );
            case 'playwright':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Path d="M4.2 8.2c0-1.2 1.1-2.1 2.4-1.8l5.2 1.2c.9.2 1.5 1 1.5 1.9v3.2c0 2.9-2 5.2-4.6 5.2S4.2 15.6 4.2 12.7V8.2Z" fill="#2EAD33" />
                        <Circle cx="7.2" cy="10.8" r="0.9" fill="#FFFFFF" />
                        <Circle cx="10.3" cy="11.3" r="0.9" fill="#FFFFFF" />
                        <Path d="M7.2 13.8c.9.7 2.2.8 3.2.2" stroke="#FFFFFF" strokeWidth={1.2} strokeLinecap="round" />
                        <Path d="M11.6 7.4c0-1.1 1-2 2.2-1.8l4.8.8c1 .2 1.7 1 1.7 2v3.8c0 3-2 5.5-4.8 5.5-2.1 0-3.9-1.5-4.4-3.7" fill="#E2574C" fillOpacity={0.94} />
                        <Circle cx="14.5" cy="10.5" r="0.9" fill="#FFFFFF" />
                        <Circle cx="17.6" cy="10.8" r="0.9" fill="#FFFFFF" />
                        <Path d="M14.3 13.7c1 .7 2.3.7 3.3.1" stroke="#FFFFFF" strokeWidth={1.2} strokeLinecap="round" />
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
                        <Path d="M12 4.5v10.5m0 0l-4-4m4 4l4-4" stroke="#FFFFFF" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
                        <Path d="M5 17.5v1a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-1" stroke="#FFFFFF" strokeWidth={1.8} strokeLinecap="round" />
                    </Svg>
                );
            case 'openapi':
                return <YulorIcon name="code" size={glyphSize - 2} color="#FFFFFF" strokeWidth={1.9} />;
            case 'image-gen':
                return (
                    <Svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill="none">
                        <Rect x="4.5" y="5" width="15" height="14" rx="2.8" stroke="#FFFFFF" strokeWidth={1.75} />
                        <Circle cx="9.2" cy="9.5" r="1.4" fill="#FFFFFF" />
                        <Path d="M5.5 16.5l4.2-4.2 3 3 2.5-2.5 3.3 3.7" stroke="#FFFFFF" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                );
            default:
                return (
                    <YulorIcon
                        name={resolveSemanticLucideIcon(item)}
                        size={Math.round(size * 0.46)}
                        color={surface.fg}
                        strokeWidth={1.75}
                    />
                );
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
