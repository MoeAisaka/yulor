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
    it('keeps composer and worker working marquees 100% GPU-composited without offset-distance, SVG masks, blur, or blur/hide freeze', () => {
        const rainbowCss = stripComments(src('utils/lmcRainbow.ts'));
        expect(rainbowCss).not.toContain('100vmax');
        expect(rainbowCss).not.toContain('min(1024px');
        expect(rainbowCss).not.toMatch(/filter:\s*blur\(/);
        expect(rainbowCss).not.toContain('box-shadow');
        expect(rainbowCss).not.toContain('offset-path');
        expect(rainbowCss).not.toContain('offset-distance');
        expect(rainbowCss).not.toContain('-webkit-mask-box-image');
        expect(rainbowCss).not.toContain('mask-border');
        expect(rainbowCss).not.toContain('feGaussianBlur');
        expect(rainbowCss).toContain('@keyframes lmc-rainbow-spin-lite');
        expect(rainbowCss).toContain('translate3d(-50%, -50%, 0) scale(2.8)');
        expect(rainbowCss).toContain('will-change: transform;');
        expect(rainbowCss).toContain('[data-lmc-glow="true"]');
        expect(rainbowCss).toContain('[data-lmc-glow="lite"]');
        expect(rainbowCss).toContain('data-lmc-motion="off"');
        expect(rainbowCss).toContain('prefers-reduced-motion: reduce');
        expect(rainbowCss).not.toContain(legacyPageHiddenAttr);
        expect(rainbowCss).not.toContain(legacyWindowIdleAttr);
        expect(rainbowCss).not.toContain('animation-play-state: paused');

        const agentInput = src('components/AgentInput.tsx');
        const rainbowMounts = agentInput.match(/lmcRainbow:\s*'true'/g) ?? [];
        expect(rainbowMounts.length).toBe(1);
        expect(agentInput).not.toContain("lmcBloom: 'true'");
        expect(agentInput).toContain("lmcGlow: 'true'");
        expect(agentInput).toContain("overflow: 'clip' as any");
        expect(agentInput).toContain("transform: 'translateZ(0)'");

        // Keep glow layers strictly clipped and painted inside their bounds, and
        // ensure non-scrolling chat/worker/checklist wrappers use overflow: clip on Web so
        // dragging/swiping in blank space can never scroll a card out of its own box.
        expect(rainbowCss).toContain('overflow: clip;');
        expect(rainbowCss).toContain('contain: layout paint;');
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
        expect(chatHeader).toContain("backdropFilter: 'blur(10px) saturate(1.08)'");
        expect(chatHeader).toContain("maskStops.push('transparent 100%')");
        expect(chatHeader).toContain('export const CHAT_HEADER_WEB_FEATHER_HEIGHT = 40;');
        expect(chatHeader).toContain('buildChatHeaderWebScrimStyles(barBottom, CHAT_HEADER_WEB_FEATHER_HEIGHT, theme.colors.surface)');
        expect(chatHeader).toContain("lmcChatHeaderPlate: 'true'");
        expect(chatHeader).toContain("lmcChatBackdrop: 'true'");
        // iOS Safari / PWA WebKit: the header plate stays solid (no backdropFilter),
        // the below-bar veil starts strictly below barBottom with zero transform,
        // and controls ride their own composited layer above both.
        const code = stripComments(chatHeader);
        const block = (name: string) => {
            const start = code.indexOf(`    ${name}: {`);
            expect(start).toBeGreaterThan(-1);
            return code.slice(start, code.indexOf('\n    },', start));
        };
        expect(block('container')).toContain("isolation: 'isolate'");
        const plate = block('webHeaderPlate');
        expect(plate).toContain('top: 0');
        expect(plate).not.toContain('backdropFilter');
        const scrim = block('webScrim');
        expect(scrim).toContain('zIndex: 0');
        expect(scrim).not.toContain('transform');
        expect(scrim).not.toContain('top: 0');
        const wrapper = block('contentWrapper');
        expect(wrapper).toContain("position: 'relative'");
        expect(wrapper).toContain('zIndex: 2');
        expect(wrapper).toContain("isolation: 'isolate'");
        expect(wrapper).toContain("transform: 'translate3d(0, 0, 0)'");
        expect(chatHeader).not.toContain('{!isTablet && (');

        // Floating top notices/banners, resource popover, and tool overlay must sit above
        // the header's zIndex 1000 frosted webScrim so they are never blurred by it.
        const sessionView = src('-session/SessionView.tsx');
        const headerIdx = sessionView.indexOf("lmcSessionHeader: 'true'");
        const noticeIdx = sessionView.indexOf('<EngineDiagnosticBanner ');
        expect(sessionView).not.toContain('NewVersionNotice');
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

    it('keeps two-second heartbeats and one-second clocks away from the transcript and the session store', () => {
        const syncSource = stripComments(src('sync/sync.ts'));
        const flush = syncSource.slice(syncSource.indexOf('private flushActivityUpdates'), syncSource.indexOf('private handleEphemeralUpdate'));
        expect(flush).toContain('isTimestampOnlyHeartbeat(session, update)');
        expect(flush).toContain('applyPresence(heartbeats)');

        // The two heaviest trees ask only for what they show.
        for (const file of ['components/ChatList.tsx', '-session/SessionView.tsx']) {
            expect(stripComments(src(file))).not.toContain('useAllSessions');
        }
        expect(src('components/ChatList.tsx')).toContain('useHasWorkingHubWorkers(props.sessionId)');
        expect(src('-session/SessionView.tsx')).toContain('useResumeConcurrency(sessionId, isDisconnected && canResume');

        // The live row sits beside the list's rows, and owns its clock in a leaf.
        const chatList = stripComments(src('components/ChatList.tsx'));
        expect(chatList).not.toMatch(/setInterval|useElapsedTime/);
        const row = stripComments(src('components/lmc/TurnLivenessRow.tsx'));
        expect(row.match(/useElapsedTime\(/g)).toHaveLength(1);
        expect(row).toMatch(/const Elapsed = React\.memo\([^]*?useElapsedTime\(since\)/);
        expect(row).not.toMatch(/useSessionPresence|state\.sessionPresence/);

        // Service status lives in its own store, so a countdown wakes no session list.
        expect(stripComments(src('sync/platformNotice.ts'))).not.toContain("from './storage'");
    });

    it('keeps the turn timeline clock in one leaf so an open timeline never re-renders whole', () => {
        expect(stripComments(src('components/ToolGroupView.tsx'))).not.toMatch(/useElapsedTime|Date\.now\(\)/);
        const timeline = stripComments(src('components/TurnTimeline.tsx'));
        expect(timeline.match(/useElapsedTime\(/g)).toHaveLength(1);
        expect(timeline).toMatch(/const StepElapsed = React\.memo\([^]*?useElapsedTime\(since\)/);
        expect(timeline).toMatch(/const TimelineRow = React\.memo\([^]*?, sameTimelineRow\);/);
        // A per-row closure here would defeat the memo.
        expect(timeline).toContain('onOpen={open}');
    });

    it('keeps one offline notice, toast-only copy feedback and one session top slot', () => {
        const newSession = stripComments(src('app/(app)/new/index.tsx'));
        expect(newSession.match(/<OfflineNotice /g)).toHaveLength(1);
        expect(newSession).not.toContain('cloud-offline-outline');

        const copyAlert = /Clipboard\.setStringAsync\([^\n]*\n\s*Modal\.alert/;
        for (const file of ['app/(app)/session/[id]/info.tsx', 'components/lmc/settings/DevicesUpgradePane.tsx', 'utils/copySessionMetadataToClipboard.ts']) {
            expect(src(file)).not.toMatch(copyAlert);
            expect(src(file)).toContain('showToast(');
        }

        const sessionView = stripComments(src('-session/SessionView.tsx'));
        expect(sessionView.match(/<SessionTopBannerSlot /g)).toHaveLength(1);
        expect(sessionView).not.toMatch(/#FFF3CD|#856404/);
    });
});
