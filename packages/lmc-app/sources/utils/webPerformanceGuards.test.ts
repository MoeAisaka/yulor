import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const legacyPageHiddenAttr = ['data-lmc-page', 'hidden'].join('-');
const legacyWindowIdleAttr = ['data-lmc-window', 'idle'].join('-');
const legacyPageHiddenKey = ['lmcPage', 'Hidden'].join('');
const legacyWindowIdleKey = ['lmcWindow', 'Idle'].join('');
const legacyBlurIdleConst = ['WINDOW_BLUR', 'IDLE_MS'].join('_');
const legacyWebHiddenHelper = ['isWebDocument', 'Hidden'].join('');

describe('Web GPU / CPU performance guards without background/blur freeze', () => {
    it('keeps composer working rainbow perimeter-tracking, contour-masked bloom blur-free, uncapped on wide displays, and never paused on blur/hide', () => {
        const rainbowCss = stripComments(src('utils/lmcRainbow.ts'));
        expect(rainbowCss).not.toContain('100vmax');
        expect(rainbowCss).not.toContain('min(1024px');
        expect(rainbowCss).not.toMatch(/filter:\s*blur\(/);
        expect(rainbowCss).not.toContain('box-shadow');
        expect(rainbowCss).toContain('offset-path: inset(12px round 20px)');
        expect(rainbowCss).toContain('offset-path: inset(0 round 21.5px)');
        expect(rainbowCss).toContain('offset-rotate: 0deg');
        expect(rainbowCss).toContain('circle closest-side');
        expect(rainbowCss).toContain('-webkit-mask-box-image-slice: 36 fill');
        expect(rainbowCss).toContain('@keyframes lmc-rainbow-orbit');
        expect(rainbowCss).toContain('@keyframes lmc-rainbow-breathe');
        expect(rainbowCss).toContain('data-lmc-bloom="true"');
        expect(rainbowCss).toContain('data-lmc-motion="off"');
        expect(rainbowCss).not.toContain(legacyPageHiddenAttr);
        expect(rainbowCss).not.toContain(legacyWindowIdleAttr);
        expect(rainbowCss).not.toContain('animation-play-state: paused');

        const agentInput = src('components/AgentInput.tsx');
        const rainbowMounts = agentInput.match(/lmcRainbow:\s*'true'/g) ?? [];
        expect(rainbowMounts.length).toBe(1);
        expect(agentInput).toContain("lmcBloom: 'true'");
        expect(agentInput).toContain('left: 4, right: 4, top: -12, bottom: -12');

        // Keep orbiting glow/bloom orbs strictly clipped and painted inside their bounds, and
        // ensure non-scrolling chat/worker/checklist wrappers use overflow: clip on Web so
        // dragging/swiping in blank space can never scroll a card out of its own box.
        expect(rainbowCss).toContain('overflow: clip;');
        expect(rainbowCss).toContain('contain: layout paint;');
        expect(rainbowCss).toContain('[data-lmc-glow="lite"]');
        expect(rainbowCss).toContain('@keyframes lmc-rainbow-spin-lite');
        const orchCards = src('components/lmc/OrchestrationCards.tsx');
        expect(orchCards).toContain("overflow: Platform.select({ web: 'clip' as any, default: 'hidden' })");
        expect(orchCards).toContain("lmcGlow: 'lite'");
        expect(orchCards).not.toContain("lmcBloom: 'true'");
        expect(src('components/MessageView.tsx')).toContain("overflow: Platform.select({ web: 'clip' as any, default: 'hidden' })");
        expect(src('components/ToolGroupView.tsx')).toContain("overflow: Platform.select({ web: 'clip' as any, default: 'hidden' })");
        expect(src('components/lmc/LiveStepChecklistBar.tsx')).toContain("overflow: Platform.select({ web: 'clip' as any, default: 'hidden' })");
        expect(src('interaction.css')).toContain('overflow: clip;');
    });

    it('keeps bottom transcript fade blur-free while frosting the top header veil against text bleed-through', () => {
        const themeCss = src('theme.css');
        const fadeStart = themeCss.indexOf('[data-lmc-composer-fade]::before');
        const fadeEnd = themeCss.indexOf('}', fadeStart);
        const fadeRule = themeCss.slice(fadeStart, fadeEnd + 1);
        expect(fadeRule).not.toContain('backdrop-filter');

        const chatHeader = src('components/ChatHeaderView.tsx');
        expect(chatHeader).toContain("backdropFilter: 'blur(16px) saturate(1.12)'");
        expect(chatHeader).toContain("rgba(0, 0, 0, 0.02) 91%, transparent 100%");
        expect(chatHeader).toContain('+ 76');
        expect(chatHeader).toContain("lmcChatBackdrop: 'true'");
        expect(chatHeader).not.toContain('{!isTablet && (');

        // Floating top notices/banners, resource popover, and tool overlay must sit above
        // the header's zIndex 1000 frosted webScrim so they are never blurred by it.
        const sessionView = src('-session/SessionView.tsx');
        const headerIdx = sessionView.indexOf("lmcSessionHeader: 'true'");
        const noticeIdx = sessionView.indexOf('<NewVersionNotice />');
        expect(headerIdx).toBeGreaterThan(-1);
        expect(noticeIdx).toBeGreaterThan(headerIdx);
        expect(sessionView).toContain('zIndex: 1050');
        expect(sessionView).toContain('zIndex: 1060');
        expect(src('components/lmc/SessionToolOverlay.tsx')).toContain('zIndex: 1080');
    });

    it('defines compositor-only Web status animations while keeping reduced-motion guards and removing hidden/blur freeze rules', () => {
        const themeCss = stripComments(src('theme.css'));
        expect(themeCss).toContain('@keyframes lmc-ring-spin');
        expect(themeCss).toContain('@keyframes lmc-ring-pulse');
        expect(themeCss).toContain('@keyframes lmc-dot-pulse');
        expect(themeCss).toContain('@keyframes lmc-skeleton-pulse');
        expect(themeCss).toContain('html[data-lmc-motion="off"]');
        expect(themeCss).toContain('@media (prefers-reduced-motion: reduce)');
        expect(themeCss).not.toContain(legacyPageHiddenAttr);
        expect(themeCss).not.toContain(legacyWindowIdleAttr);
        expect(themeCss).not.toContain('animation-play-state: paused');

        const runtime = stripComments(src('components/lmc/PersonalizationRuntime.tsx'));
        expect(runtime).toContain('root.dataset.lmcMotion = motion');
        expect(runtime).not.toContain(legacyPageHiddenKey);
        expect(runtime).not.toContain(legacyWindowIdleKey);
        expect(runtime).not.toContain(legacyBlurIdleConst);
    });

    it('keeps Web status indicators off Reanimated rAF loops and avoids box-shadow animation repaints', () => {
        const ring = src('components/lmc/SessionStatusRing.tsx');
        expect(ring).toContain("if (Platform.OS === 'web') return;");
        expect(ring).toContain('lmcRingAnim');
        expect(ring).toContain('return () => {');

        const dot = src('components/StatusDot.tsx');
        expect(dot).toContain("if (Platform.OS === 'web') return;");
        expect(dot).toContain('lmcDotPulse');
        expect(dot).toContain('cancelAnimation(opacity)');

        const enter = src('components/lmc/SessionContentEnter.tsx');
        expect(enter).toContain("if (Platform.OS === 'web' || reduceMotion) return;");
        expect(enter).toContain('lmcSkeletonPulse');
        expect(enter).toContain('cancelAnimation(pulse)');

        const indicator = stripComments(src('components/SessionStatusIndicator.web.tsx'));
        expect(indicator).not.toContain('box-shadow');
        expect(indicator).not.toContain('steps(');
        expect(indicator).toContain('ease-in-out');
    });

    it('keeps animations smooth, zero-clone session switching, live 2s activity accumulator, and retired /settings/usage', () => {
        const themeCss = stripComments(src('theme.css'));
        expect(themeCss).toContain('lmc-ring-spin 1.05s linear infinite');
        expect(themeCss).toContain('lmc-ring-pulse 1.8s ease-in-out infinite');
        expect(themeCss).toContain('lmc-dot-pulse 2s ease-in-out infinite');
        expect(themeCss).not.toContain('steps(');
        expect(themeCss).toContain('contain: layout style');

        const rainbowCss = stripComments(src('utils/lmcRainbow.ts'));
        expect(rainbowCss).not.toContain('steps(');

        const usageRoute = stripComments(src('app/(app)/settings/usage.tsx'));
        expect(usageRoute).toContain("router.replace('/')");
        expect(usageRoute).toContain('openUsage(');
        expect(usageRoute).not.toContain('Stack.Screen');

        const usageDialog = stripComments(src('components/lmc/UsageDialog.tsx'));
        expect(usageDialog).not.toContain('@/app/(app)/settings/usage');

        const reveal = stripComments(src('components/lmc/useSessionReveal.ts'));
        expect(reveal).not.toContain('cloneNode');
        expect(reveal).not.toContain('querySelectorAll');

        const chatList = src('components/ChatList.tsx');
        expect(chatList).toContain("windowSize={Platform.OS === 'web' ? 7 : 21}");

        const markdownView = src('components/markdown/MarkdownView.tsx');
        expect(markdownView).toContain('loading="lazy"');
        expect(markdownView).toContain('decoding="async"');

        const syncSource = stripComments(src('sync/sync.ts'));
        expect(syncSource).toContain('new ActivityUpdateAccumulator(this.flushActivityUpdates.bind(this), 2000)');
        expect(syncSource).toContain('this.encryptionCache.clearSessionCache(evicted)');
        expect(syncSource).not.toContain(legacyWebHiddenHelper);
    });
});
