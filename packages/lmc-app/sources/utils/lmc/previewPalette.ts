/**
 * Fixed colours of previewed content, as opposed to app chrome. A page, slide
 * or film frame keeps its own ground in both themes.
 */
export const previewPalette = {
    paper: '#FFFFFF',
    paperShadow: '0 1px 3px rgba(0, 0, 0, 0.16)',
    matchInk: '#0D0D0D',
    matchFill: '#FFE28A',
    darkInk: '#EDEDED',
    /** Grounds a drawing or animation can be judged against. */
    backdrop: {
        light: '#FFFFFF',
        dark: '#111111',
        neutral: 'repeating-conic-gradient(rgba(128,128,128,0.18) 0% 25%, transparent 0% 50%) 50% / 16px 16px',
    },
    /** Network phases of a HAR waterfall, in the order they happen. */
    phase: { blocked: '#9CA3AF', dns: '#0D9488', connect: '#EA8A0C', ssl: '#A855F7', send: '#64748B', wait: '#16A34A', receive: '#2563EB' },
} as const;
