import * as React from 'react';
import { Platform, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Unified Lucide-geometry (24x24, 1.75px rounded stroke) pure-SVG icon library for Yulor.
 * Zero icon-font (.ttf) dependency, crisp optical alignment in light & dark modes,
 * renders native <svg> on Web and react-native-svg on iOS/Android.
 */
type SvgNode =
    | ['path', { d: string; fill?: string; stroke?: string; strokeWidth?: number }]
    | ['circle', { cx: number; cy: number; r: number; fill?: string; stroke?: string; strokeWidth?: number }]
    | ['rect', { x: number; y: number; width: number; height: number; rx?: number; fill?: string; stroke?: string }]
    | ['ellipse', { cx: number; cy: number; rx: number; ry: number; fill?: string }]
    | ['line', { x1: number; y1: number; x2: number; y2: number }]
    | ['polyline', { points: string }];

const ICON_PATHS = {
    'panel-left': [
        ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }],
        ['path', { d: 'M9 4v16' }],
    ],
    layers: [
        ['path', { d: 'M12 3L3 8l9 5 9-5-9-5z' }],
        ['path', { d: 'M3 13l9 5 9-5' }],
    ],
    'layout-grid': [
        ['rect', { x: 3.5, y: 3.5, width: 7, height: 7, rx: 1.8 }],
        ['rect', { x: 13.5, y: 3.5, width: 7, height: 7, rx: 1.8 }],
        ['rect', { x: 3.5, y: 13.5, width: 7, height: 7, rx: 1.8 }],
        ['rect', { x: 13.5, y: 13.5, width: 7, height: 7, rx: 1.8 }],
    ],
    'blocks-plus': [
        ['rect', { x: 3.5, y: 3.5, width: 7, height: 7, rx: 1.8 }],
        ['rect', { x: 13.5, y: 3.5, width: 7, height: 7, rx: 1.8 }],
        ['rect', { x: 3.5, y: 13.5, width: 7, height: 7, rx: 1.8 }],
        ['path', { d: 'M17 13.5v7M13.5 17h7' }],
    ],
    ellipsis: [
        ['circle', { cx: 6, cy: 12, r: 1.25, fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: 12, cy: 12, r: 1.25, fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: 18, cy: 12, r: 1.25, fill: 'currentColor', stroke: 'none' }],
    ],
    plus: [
        ['path', { d: 'M12 5v14M5 12h14' }],
    ],
    x: [
        ['path', { d: 'M18 6L6 18M6 6l12 12' }],
    ],
    'x-circle': [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M15 9l-6 6M9 9l6 6' }],
    ],
    check: [
        ['path', { d: 'M20 6L9 17l-5-5' }],
    ],
    'check-circle': [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M8.5 12.3l2.3 2.3 4.8-5' }],
    ],
    'arrow-up': [
        ['path', { d: 'M12 19V5M6 11l6-6 6 6' }],
    ],
    'chevron-left': [
        ['path', { d: 'M15 18l-6-6 6-6' }],
    ],
    'chevron-right': [
        ['path', { d: 'M9 18l6-6-6-6' }],
    ],
    'chevron-down': [
        ['path', { d: 'M6 9l6 6 6-6' }],
    ],
    search: [
        ['circle', { cx: 11, cy: 11, r: 7 }],
        ['path', { d: 'M20 20l-3.8-3.8' }],
    ],
    'file-text': [
        ['path', { d: 'M14.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5L14.5 3z' }],
        ['path', { d: 'M14 3v5h5M9 13h6M9 17h4' }],
    ],
    pencil: [
        ['path', { d: 'M12 20h9' }],
        ['path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z' }],
    ],
    terminal: [
        ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }],
        ['path', { d: 'M7.5 10l2.6 2.2-2.6 2.2M12.5 14.5h4' }],
    ],
    globe: [
        ['circle', { cx: 12, cy: 12, r: 8.5 }],
        ['path', { d: 'M3.8 12h16.4' }],
        ['ellipse', { cx: 12, cy: 12, rx: 3.8, ry: 8.5 }],
    ],
    wrench: [
        ['path', { d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a5.5 5.5 0 0 1-7.4 7.4l-6.6 6.6a2.1 2.1 0 0 1-3-3l6.6-6.6a5.5 5.5 0 0 1 7.4-7.4l-3.1 3.1z' }],
    ],
    clock: [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M12 7v5l3.2 2' }],
    ],
    square: [
        ['rect', { x: 5.5, y: 5.5, width: 13, height: 13, rx: 2.5 }],
    ],
    'help-circle': [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M9.2 9.2a2.8 2.8 0 0 1 5.4.9c0 1.9-2.6 2.4-2.6 4' }],
        ['circle', { cx: 12, cy: 17.2, r: 0.75, fill: 'currentColor', stroke: 'none' }],
    ],
    sparkles: [
        ['path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }],
        ['path', { d: 'M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z', strokeWidth: 1.4 }],
    ],
    lightbulb: [
        ['path', { d: 'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1.3.5 2.6 1.5 3.5.8.8 1.3 1.5 1.5 2.5' }],
        ['path', { d: 'M9.5 18h5M10.5 21h3' }],
    ],
    settings: [
        ['circle', { cx: 12, cy: 12, r: 3 }],
        ['path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.2.7.83 1.17 1.55 1.17H21a2 2 0 1 1 0 4h-.09c-.72 0-1.35.47-1.51 1.17z' }],
    ],
    contrast: [
        ['circle', { cx: 12, cy: 12, r: 8.5 }],
        ['path', { d: 'M12 3.5v17' }],
        ['path', { d: 'M12 8.5l5.5-2.5M12 13l7-3M12 17.5l5-2.2' }],
    ],
    'message-circle': [
        ['path', { d: 'M20.5 12a8.2 8.2 0 0 1-8.2 8.2H5.5l2.2-2.9A8.2 8.2 0 1 1 20.5 12z' }],
    ],
    laptop: [
        ['rect', { x: 3.5, y: 4.5, width: 17, height: 11.5, rx: 2.2 }],
        ['path', { d: 'M2 19h20' }],
    ],
    sliders: [
        ['path', { d: 'M4 7h4M12 7h8M4 12h10M18 12h2M4 17h6M14 17h6' }],
        ['circle', { cx: 10, cy: 7, r: 2 }],
        ['circle', { cx: 16, cy: 12, r: 2 }],
        ['circle', { cx: 12, cy: 17, r: 2 }],
    ],
    'user-circle': [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['circle', { cx: 12, cy: 9.5, r: 2.8 }],
        ['path', { d: 'M6.6 18.8c1.1-2.2 3.1-3.3 5.4-3.3s4.3 1.1 5.4 3.3' }],
    ],
    // Lucide `users` geometry (24x24, 1.75 stroke like the rest of the set).
    users: [
        ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
        ['circle', { cx: 9, cy: 7, r: 4 }],
        ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }],
        ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }],
    ],
    info: [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M12 16v-4.2' }],
        ['circle', { cx: 12, cy: 8.2, r: 0.75, fill: 'currentColor', stroke: 'none' }],
    ],
    key: [
        ['circle', { cx: 8, cy: 15, r: 4 }],
        ['path', { d: 'M10.85 12.15L19 4M16 7l2.5 2.5M18.5 4.5L21 7' }],
    ],
    'shield-check': [
        ['path', { d: 'M12 3l7 2.8v5.2c0 4.6-2.9 8-7 9.5-4.1-1.5-7-4.9-7-9.5V5.8L12 3z' }],
        ['path', { d: 'M9 12.1l2 2.1 4.2-4.4' }],
    ],
    play: [
        ['path', { d: 'M7 5.2l11.5 6.8L7 18.8V5.2z', fill: 'currentColor' }],
    ],
    zap: [
        ['path', { d: 'M13 3L5.5 13.5H12L11 21l7.5-10.5H12L13 3z' }],
    ],
    gauge: [
        ['path', { d: 'M12 14l4-4' }],
        ['path', { d: 'M3.8 16.5a9 9 0 1 1 16.4 0' }],
    ],
    code: [
        ['path', { d: 'M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5.5l-3 13' }],
    ],
    'align-left': [
        ['path', { d: 'M5 7h14M5 12h14M5 17h8' }],
        ['circle', { cx: 17.5, cy: 17, r: 1.8 }],
    ],
    folder: [
        ['path', { d: 'M3.5 7a2 2 0 0 1 2-2h4.2l2 2h6.8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z' }],
    ],
    'folder-plus': [
        ['path', { d: 'M3.5 7a2 2 0 0 1 2-2h4.2l2 2h6.8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7z' }],
        ['path', { d: 'M12 10.5v5M9.5 13h5' }],
    ],
    trash: [
        ['path', { d: 'M4 7h16M9.5 4h5M6 7l1 12.5a2 2 0 0 0 2 1.5h6a2 2 0 0 0 2-1.5L18 7' }],
        ['path', { d: 'M10 11v6M14 11v6' }],
    ],
    lock: [
        ['rect', { x: 5, y: 11, width: 14, height: 9.5, rx: 2.2 }],
        ['path', { d: 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3' }],
    ],
    'external-link': [
        ['path', { d: 'M14 4h6v6M10 14L20 4M19 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4.5' }],
    ],
    undo: [
        ['path', { d: 'M9 14L4 9l5-5' }],
        ['path', { d: 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11' }],
    ],
    refresh: [
        ['path', { d: 'M21 12a9 9 0 1 1-2.64-6.36L21 8' }],
        ['path', { d: 'M21 3v5h-5' }],
    ],
    'bar-chart': [
        ['path', { d: 'M4 19.5h16' }],
        ['path', { d: 'M8 19.5v-6M12 19.5V6.5M16 19.5v-10' }],
    ],
    image: [
        ['rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2.5 }],
        ['circle', { cx: 8.8, cy: 9.2, r: 1.5 }],
        ['path', { d: 'M20.5 15.5l-4.6-4.6a1.5 1.5 0 0 0-2.1 0L6 19.5' }],
    ],
    'file-plus': [
        ['path', { d: 'M14.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5L14.5 3z' }],
        ['path', { d: 'M14 3v5h5M12 11.5v6M9 14.5h6' }],
    ],
    clipboard: [
        ['rect', { x: 8.5, y: 3, width: 7, height: 3.5, rx: 1 }],
        ['path', { d: 'M15.5 4.8H17a2 2 0 0 1 2 2v12.2a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6.8a2 2 0 0 1 2-2h1.5' }],
    ],
    shield: [
        ['path', { d: 'M12 3l7 2.8v5.2c0 4.6-2.9 8-7 9.5-4.1-1.5-7-4.9-7-9.5V5.8L12 3z' }],
    ],
    copy: [
        ['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
        ['path', { d: 'M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5' }],
    ],
    eye: [
        ['path', { d: 'M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z' }],
        ['circle', { cx: 12, cy: 12, r: 2.8 }],
    ],
    'eye-off': [
        ['path', { d: 'M3 3l18 18' }],
        ['path', { d: 'M10.6 10.6a2.5 2.5 0 0 0 3.4 3.4' }],
        ['path', { d: 'M9.5 5.6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.5 16.5 0 0 1-3.3 4.2' }],
        ['path', { d: 'M6.2 6.8A16.7 16.7 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.5 0 2.9-.3 4.1-.9' }],
    ],
    'alert-circle': [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M12 8v4.5' }],
        ['circle', { cx: 12, cy: 16.2, r: 0.75, fill: 'currentColor', stroke: 'none' }],
    ],
    link: [
        ['path', { d: 'M10 13a5 5 0 0 0 7.1 0l2.4-2.4a5 5 0 0 0-7.1-7.1L11 4.9' }],
        ['path', { d: 'M14 11a5 5 0 0 0-7.1 0L4.5 13.4a5 5 0 0 0 7.1 7.1L13 19.1' }],
    ],
} as const satisfies Record<string, readonly SvgNode[]>;

export type YulorIconName = keyof typeof ICON_PATHS;

export interface YulorIconProps {
    name: YulorIconName;
    size?: number;
    color?: string;
    strokeWidth?: number;
    style?: StyleProp<ViewStyle>;
    testID?: string;
}

type NativeSvgLib = typeof import('react-native-svg');
let cachedNativeSvg: NativeSvgLib | null | undefined;
function getNativeSvg(): NativeSvgLib | null {
    if (cachedNativeSvg !== undefined) return cachedNativeSvg;
    try {
        cachedNativeSvg = require('react-native-svg') as NativeSvgLib;
    } catch {
        cachedNativeSvg = null;
    }
    return cachedNativeSvg;
}

export const YulorIcon = React.memo(function YulorIcon({
    name,
    size = 18,
    color = 'currentColor',
    strokeWidth = 1.75,
    style,
    testID,
}: YulorIconProps) {
    const nodes = ICON_PATHS[name];

    if (Platform.OS === 'web') {
        return React.createElement(
            'svg',
            {
                viewBox: '0 0 24 24',
                width: size,
                height: size,
                fill: 'none',
                stroke: color,
                strokeWidth,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                'aria-hidden': true,
                'data-yulor-icon': name,
                'data-testid': testID,
                style: {
                    display: 'block',
                    flexShrink: 0,
                    ...(style && !Array.isArray(style) ? (style as Record<string, unknown>) : {}),
                },
            },
            nodes.map(([tag, attrs], idx) => {
                const resolved: Record<string, unknown> = { key: idx, ...attrs };
                if (resolved.fill === 'currentColor') resolved.fill = color;
                return React.createElement(tag, resolved);
            }),
        );
    }

    const rnSvg = getNativeSvg();
    if (!rnSvg) {
        return React.createElement('svg', {
            viewBox: '0 0 24 24',
            width: size,
            height: size,
            'data-yulor-icon': name,
            testID,
        });
    }

    const SvgRoot = rnSvg.default ?? (rnSvg as any).Svg;
    const tagMap: Record<SvgNode[0], React.ComponentType<any>> = {
        path: rnSvg.Path,
        circle: rnSvg.Circle,
        rect: rnSvg.Rect,
        ellipse: rnSvg.Ellipse,
        line: rnSvg.Line,
        polyline: rnSvg.Polyline,
    };

    return React.createElement(
        SvgRoot,
        {
            viewBox: '0 0 24 24',
            width: size,
            height: size,
            fill: 'none',
            style,
            testID,
        },
        nodes.map(([tag, attrs], idx) => {
            const Comp = tagMap[tag];
            if (!Comp) return null;
            const resolved: Record<string, unknown> = {
                key: idx,
                stroke: (attrs as any).stroke ?? color,
                strokeWidth: (attrs as any).strokeWidth ?? strokeWidth,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                ...attrs,
            };
            if (resolved.fill === 'currentColor') resolved.fill = color;
            return React.createElement(Comp, resolved);
        }),
    );
});
