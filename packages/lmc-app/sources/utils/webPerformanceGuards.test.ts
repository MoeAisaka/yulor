import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { MARKDOWN_TONE_INK } from '../components/markdown/markdownTones';
import { uiFont, uiHeight, uiRadius, uiSpace, uiTones } from '../components/ui/tokens';

const src = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');
const files = (dir: string): string[] => readdirSync(resolve(__dirname, '..', dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
        ? files(join(dir, entry.name))
        : /\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [join(dir, entry.name)] : []);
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

    it('keeps both bottom and top transcript fades blur-free with pure alpha gradients against text bleed-through', () => {
        const themeCss = src('theme.css');
        const fadeStart = themeCss.indexOf('[data-lmc-composer-fade]::before');
        const fadeEnd = themeCss.indexOf('}', fadeStart);
        const fadeRule = themeCss.slice(fadeStart, fadeEnd + 1);
        expect(fadeRule).not.toContain('backdrop-filter');

        const chatHeader = src('components/ChatHeaderView.tsx');
        expect(chatHeader).toContain("stops.push('transparent 100%')");
        expect(chatHeader).toContain('export const CHAT_HEADER_WEB_FEATHER_HEIGHT = 36;');
        expect(chatHeader).toContain('buildChatHeaderWebScrimStyles(barBottom, CHAT_HEADER_WEB_FEATHER_HEIGHT, theme.colors.surface)');
        expect(chatHeader).toContain("lmcChatHeaderPlate: 'true'");
        expect(chatHeader).toContain("lmcChatBackdrop: 'true'");
        // Web header stays crisp with zero backdropFilter blur smear over scrolling transcript text:
        // solid opaque plate behind bar controls + pure surface-to-transparent smootherstep fade below barBottom.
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
        expect(scrim).not.toMatch(/backdropFilter|maskImage/i);
        expect(scrim).not.toContain('transform');
        expect(scrim).not.toContain('top: 0');
        const backdropJsxStart = code.indexOf("lmcChatBackdrop: 'true'");
        const backdropJsxEnd = code.indexOf('/>', backdropJsxStart);
        expect(code.slice(backdropJsxStart, backdropJsxEnd)).not.toMatch(/backdropFilter|maskImage/i);
        const wrapper = block('contentWrapper');
        expect(wrapper).toContain("position: 'relative'");
        expect(wrapper).toContain('zIndex: 2');
        expect(wrapper).toContain("isolation: 'isolate'");
        expect(wrapper).toContain("transform: 'translate3d(0, 0, 0)'");
        expect(chatHeader).not.toContain('{!isTablet && (');

        // Sidebar scroll edge fades start at full 100% surface color and stay clear of the left scrollbar lane.
        const sidebarList = stripComments(src('components/lmc/DeviceEngineSessionList.tsx'));
        expect(sidebarList).toContain('const SIDEBAR_FADE_HEIGHT = 36;');
        expect(sidebarList).toContain('100 * (1 - eased)');
        expect(sidebarList).toContain("? `${color} 0%`");
        expect(sidebarList).toContain("position: 'absolute', left: 4, right: 0, height: SIDEBAR_FADE_HEIGHT");

        // Floating top notices/banners, resource popover, and tool overlay must sit above
        // the header's zIndex 1000 surface scrim so they are never occluded by it.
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
        expect(themeCss).toContain('lmc-ring-spin 1.2s linear infinite');
        expect(themeCss).toContain('lmc-ring-pulse 1.8s ease-in-out infinite');
        expect(themeCss).toContain('lmc-dot-pulse 2s ease-in-out infinite');
        expect(themeCss).not.toContain('steps(');
        expect(themeCss).toContain('contain: layout style');

        const rainbowCss = stripComments(src('utils/lmcRainbow.ts'));
        expect(rainbowCss).not.toContain('steps(');

        const usageRoute = stripComments(src('app/(app)/settings/usage.tsx'));
        expect(usageRoute).toContain('<Redirect href="/usage" />');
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

describe('text gleam and spinners stay on the compositor, in one rhythm', () => {
    it('moves the gleam with transforms only and hides it when motion is reduced', () => {
        const css = stripComments(src('theme.css'));
        expect(css).not.toContain('background-position');
        expect(css).not.toContain('background-clip');
        for (const name of ['title', 'worker']) {
            for (const layer of ['band', 'copy']) {
                const start = css.indexOf(`@keyframes lmc-shimmer-${name}-${layer} {`);
                expect(start).toBeGreaterThan(-1);
                const frames = css.slice(start, css.indexOf('\n}', start));
                expect(frames.match(/[a-z-]+(?=:)/g)!.every((property) => property === 'transform')).toBe(true);
            }
            // Different timing would let the bright copy drift off the real glyphs.
            const timing = (layer: string) => css.match(new RegExp(`animation: lmc-shimmer-${name}-${layer} ([^;]+);`))![1];
            expect(timing('copy')).toBe(timing('band'));
        }
        expect(css).toMatch(/data-lmc-motion="gentle"\] \[data-lmc-shimmer-band\],\s*html\[data-lmc-motion="off"\] \[data-lmc-shimmer-band\] \{ display: none; \}/);
        expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\[data-lmc-shimmer-band\] \{ display: none; \}/);
    });

    it('keeps surface motion on the compositor, with gentle, off and reduced-motion forms for each attribute', () => {
        const css = stripComments(src('interaction.css'));
        expect(css).not.toContain('backdrop-filter');
        for (const [, name, body] of css.matchAll(/@keyframes (yulor-(?:modal|item|tactile|cheer)[\w-]*) \{((?:[^{}]*\{[^}]*\})*)/g)) {
            const properties = [...body.matchAll(/([\w-]+)\s*:/g)].map((match) => match[1]);
            expect(properties.length, name).toBeGreaterThan(0);
            expect(properties.filter((property) => property !== 'opacity' && property !== 'transform'), name).toEqual([]);
        }
        const reduced = css.split('@media (prefers-reduced-motion: reduce)').slice(1).join('\n');
        for (const attribute of [
            'modal-panel', 'item-enter', 'queue-strip', 'queue-edit', 'queue-rail', 'mermaid-in', 'mermaid-zoom',
            'tactile-pop', 'cheer-pop', 'progress-arc', 'progress-fill', 'segment-thumb',
            'action-reveal', 'scroll-pill',
        ]) {
            expect(css, attribute).toContain(`html[data-lmc-motion="gentle"] [data-yulor-${attribute}`);
            expect(css, attribute).toContain(`html[data-lmc-motion="off"] [data-yulor-${attribute}`);
            expect(reduced, attribute).toContain(`[data-yulor-${attribute}`);
        }
        // Settled dialogs must not stay a containing block for fixed-position popovers.
        expect(css).toMatch(/@keyframes yulor-modal-panel-in \{[^]*?to \{ opacity: 1; transform: none; \}/);
        expect(css).toMatch(/yulor-modal-panel-in 210ms cubic-bezier\(\.22, 1\.08, \.36, 1\) backwards/);
    });

    it('runs overlays, thumbs and meters on transform and opacity on the web', () => {
        const css = stripComments(src('interaction.css'));
        for (const attribute of ['data-yulor-segment-thumb="true"', 'data-yulor-checklist-fill', 'data-yulor-progress-fill="true"']) {
            const rule = css.match(new RegExp(`(?:^|\\n)\\[${attribute}[^\\]]*\\] \\{([^}]*)\\}`))?.[1];
            expect(rule, attribute).toMatch(/transition: transform [^;]*;/);
            expect(rule, attribute).not.toMatch(/\b(?:width|height|left|top) \d/);
        }
        for (const name of ['lmc-toast-in', 'lmc-toast-out', 'yulor-drill-a', 'yulor-drill-b', 'lmc-shimmer-sweep']) {
            const body = css.match(new RegExp(`@keyframes ${name} \\{((?:[^{}]*\\{[^}]*\\})*)`))![1];
            expect([...body.matchAll(/([\w-]+)\s*:/g)].map((match) => match[1]).filter((property) => property !== 'opacity' && property !== 'transform'), name).toEqual([]);
        }
        const drawer = src('components/lmc/FloatingSessionDrawer.tsx');
        expect(drawer).toContain("transform: presence.shown ? 'none' : `translate3d(${-travel}px, 0, 0)`");
        expect(drawer).toContain('if (WEB) return;');
        // The deck's blur has one strength; only its layer fades.
        const deck = src('components/lmc/SidebarStageManager.web.tsx');
        expect(deck).not.toMatch(/stage-deck="open"\]\{[^}]*backdrop-filter/);
        expect(deck).not.toMatch(/transition:[^;}]*backdrop-filter/);
        for (const file of ['components/usage/leaderboard/AchievementBadge.tsx', 'components/usage/leaderboard/ArenaParts.tsx', 'components/usage/leaderboard/ChaseBar.tsx', 'components/usage/leaderboard/ProfileCard.tsx', 'components/lmc/LiveStepChecklistBar.tsx', 'components/lmc/settings/MarketplacePane.tsx']) {
            expect(src(file), file).toContain('progressFillStyle(');
        }
    });

    it('turns every status spinner once per 1.2s', () => {
        expect(src('theme.css')).toContain('lmc-ring-spin 1.2s linear infinite');
        // The checklist's ring counts steps; it does not spin.
        expect(src('interaction.css')).not.toContain('checklist-spin');
        expect(src('components/lmc/SessionStatusRing.tsx')).toContain('const SPIN_MS = 1200;');
        for (const file of ['components/TurnTimeline.tsx', 'components/ToolGroupView.tsx']) {
            expect(src(file)).not.toContain('ActivityIndicator');
        }
    });

    it('keeps the composer dock on the transcript column by reserving the same scrollbar lane', () => {
        const agentInput = stripComments(src('components/AgentInput.tsx'));
        // The transcript scrolls with a stable gutter, so its cards sit one lane inside the pane...
        expect(stripComments(src('components/ChatList.tsx'))).toContain("Platform.OS === 'web' && uiStableGutter");
        expect(src('components/ui/tokens.ts')).toContain("uiStableGutter = { scrollbarGutter: 'stable' }");
        // ...and the dock reserves exactly that lane, once, on the right only (0px with overlay scrollbars).
        expect(agentInput.match(/var\(--lmc-scrollbar-lane, 0px\)/g) ?? []).toHaveLength(1);
        expect(agentInput).toContain("const WEB_SCROLLBAR_LANE = { paddingRight: 'var(--lmc-scrollbar-lane, 0px)' } as object;");
        expect(agentInput).not.toMatch(/paddingLeft: 'var\(--lmc-scrollbar-lane/);
        // The lane wraps the centring container, so wide and centred-narrow layouts both keep their own side padding;
        // native renders the dock without the wrapper.
        expect(agentInput).toContain("if (Platform.OS !== 'web') return <>{children}</>;");
        expect(agentInput).toContain('return <View style={WEB_SCROLLBAR_LANE}>{children}</View>;');
        const wrapper = agentInput.lastIndexOf('<ComposerScrollbarLane>');
        const dock = agentInput.indexOf('<View ref={transferScopeRef} style={[');
        expect(wrapper).toBeGreaterThan(-1);
        expect(dock).toBeGreaterThan(wrapper);
        expect(agentInput.slice(wrapper, dock).trim()).toBe('<ComposerScrollbarLane>');
        expect(agentInput.match(/<\/ComposerScrollbarLane>/g) ?? []).toHaveLength(1);
        expect(agentInput.slice(dock, dock + 400)).toContain('styles.container');
        expect(agentInput.slice(dock, dock + 900)).toContain('{ maxWidth: chatMaxWidth }');
        // The lane is measured once at startup and published for every consumer.
        expect(src('components/lmc/PersonalizationRuntime.tsx')).toContain("setProperty('--lmc-scrollbar-lane', `${measureScrollbarLane()}px`)");
    });

    it('holds the scrollbar lane open wherever growing content could start to overflow', () => {
        for (const file of [
            'components/ItemList.tsx', 'components/ChatList.tsx', 'components/lmc/AccountMenu.tsx', 'components/lmc/DeviceEngineSessionList.tsx',
            'components/lmc/MembersDialog.tsx', 'components/lmc/ResourceSharingDialog.tsx', 'components/lmc/settings/LmcSettingsDialog.tsx',
            'components/lmc/settings/MarketplacePane.tsx',
        ]) expect(src(file).match(/\buiStableGutter\b/g)?.length ?? 0, file).toBeGreaterThan(1);
        // One scrollbar rule for the page: prose does not keep an always-visible copy.
        expect(src('components/markdown/readingStyles.ts')).not.toContain('scrollbar');
        // Chromium drops its ::-webkit-scrollbar styling wherever these are set.
        for (const file of files('components')) expect(stripComments(src(file)), file).not.toMatch(/scrollbarColor|scrollbarWidth: '(?:thin|auto)'/);
    });

    it('draws the running timeline on one surface', () => {
        const timeline = src('components/TurnTimeline.tsx');
        const parallel = timeline.slice(timeline.indexOf('    parallel: {'), timeline.indexOf('    parallelTitle:'));
        expect(parallel).toContain('hairlineWidth');
        expect(parallel).not.toMatch(/backgroundColor|borderRadius|borderWidth/);
        expect(timeline).not.toContain('running || selected');
    });

    it('splits the heavy settings panes out of first load', () => {
        const heavy = /from '[^']*\/(MarketplacePane|MembersDialog|DevicesUpgradePane|LanSshGuideDialog|ResourceSharingDialog)'/;
        const walk = (dir: string): string[] => readdirSync(resolve(__dirname, '..', dir), { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? walk(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [join(dir, entry.name)] : []);
        // One static import anywhere on the eager path pulls the whole pane back in.
        const offenders = [...walk('app'), ...walk('components'), ...walk('-session')].filter((file) => heavy.test(src(file)));
        expect(offenders).toEqual([]);
    });
});

/**
 * Design-token ratchet. New shared pieces are held to the scale; older files are
 * held to a ceiling that may only be lowered. When a cleanup makes a count drop,
 * lower the number here in the same change so it cannot creep back.
 */
describe('design-token guard', () => {
    const count = (code: string, pattern: RegExp) => (code.match(pattern) ?? []).length;
    const HALF_PIXEL_FONT = /fontSize:\s*\d+\.\d+/g;
    const TINY_FONT = /fontSize:\s*(?:[0-9]|10)(?:\.\d+)?\b(?!\.)/g;
    const AMBER = /#D97706/gi;
    // `color:` inside a style object; icon props are written `color={...}` or `color="..."`.
    const AMBER_TEXT = /(?<![A-Za-z])color:[^,\n]*#D97706/gi;

    const HELD_TO_TOKENS = [
        ...files('components/ui'),
        'components/OfflineNotice.tsx',
        'components/ShimmerBand.tsx',
        'components/ShimmerText.web.tsx',
        'components/TurnTimeline.tsx',
        'components/lmc/PaneToolbar.tsx',
        'components/lmc/SegmentedTabs.tsx',
        'components/lmc/SessionTopBannerSlot.tsx',
        'components/lmc/SlidingDeviceSegmentedControl.tsx',
        'components/lmc/TurnLivenessRow.tsx',
        'components/lmc/settings/lazySettingsPanes.tsx',
        'components/lmc/settings/settingsPrimitives.tsx',
    ];
    /** Migrated screens: whole-pixel type is held; amber may remain on icons and dots. */
    const WHOLE_PIXEL_SCREENS = [
        'components/ChatList.tsx',
        'components/LmcLogin.tsx',
        'components/SidebarView.tsx',
        'components/ToolGroupView.tsx',
        'components/lmc/LivePreviewPane.tsx',
        'components/lmc/LiveStepChecklistBar.tsx',
        'components/lmc/PlatformNoticePill.tsx',
        'components/lmc/RemoteBrowserPane.tsx',
        'components/lmc/WorktreeStatusBanner.tsx',
        'components/lmc/cluster/ClusterSessionPill.tsx',
        'components/lmc/settings/DevicesUpgradePane.tsx',
        'components/lmc/settings/LmcSettingsDialog.tsx',
        'components/lmc/settings/MarketplacePane.tsx',
        'components/lmc/settings/ServerHealthCard.tsx',
    ];

    it.each(WHOLE_PIXEL_SCREENS)('%s stays on whole-pixel type of 11px or larger', (file) => {
        const code = stripComments(src(file));
        expect(code.match(HALF_PIXEL_FONT) ?? []).toEqual([]);
        expect(code.match(TINY_FONT) ?? []).toEqual([]);
    });

    it.each(HELD_TO_TOKENS)('%s uses whole-pixel type, 11px or larger, and no raw amber', (file) => {
        const code = stripComments(src(file));
        expect(code.match(HALF_PIXEL_FONT) ?? []).toEqual([]);
        expect(code.match(TINY_FONT) ?? []).toEqual([]);
        expect(code.match(AMBER) ?? []).toEqual([]);
    });

    it('keeps tone text at 4.5:1 or better, on the surface and on its own tint', () => {
        const parse = (color: string): [number, number, number, number] => {
            if (color.startsWith('#')) return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).concat(1) as any;
            return color.match(/[\d.]+/g)!.map(Number) as any;
        };
        const over = (top: string, base: string): [number, number, number] => {
            const [r, g, b, a] = parse(top), under = parse(base);
            return [r, g, b].map((c, i) => c * a + under[i] * (1 - a)) as any;
        };
        const luminance = (rgb: number[]) => {
            const [r, g, b] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const contrast = (a: number[], b: number[]) => {
            const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (hi + 0.05) / (lo + 0.05);
        };
        for (const dark of [false, true]) {
            const surface = dark ? '#212121' : '#FFFFFF';
            const tones = uiTones({ dark, colors: { textSecondary: dark ? '#CAC4D0' : '#49454F', textLink: '#0060F0', surface } } as any);
            for (const tone of ['neutral', 'success', 'warning', 'danger'] as const) {
                const ink = over(tones[tone].fg, surface);
                expect(contrast(ink, over(surface, surface)), `${tone} on surface, dark=${dark}`).toBeGreaterThanOrEqual(4.5);
                expect(contrast(ink, over(tones[tone].bg, surface)), `${tone} on tint, dark=${dark}`).toBeGreaterThanOrEqual(4.5);
            }
        }
        for (const [mode, surface] of [['light', '#FFFFFF'], ['dark', '#212121']] as const) {
            for (const [tone, ink] of Object.entries(MARKDOWN_TONE_INK[mode])) {
                expect(contrast(over(ink, surface), over(surface, surface)), `prose ${tone}, ${mode}`).toBeGreaterThanOrEqual(4.5);
            }
        }
        for (const scale of [uiHeight, uiRadius, uiSpace]) expect(Object.values(scale).every(Number.isInteger)).toBe(true);
        for (const { fontSize, lineHeight } of Object.values(uiFont)) expect(Number.isInteger(fontSize) && Number.isInteger(lineHeight)).toBe(true);
    });

    it('lets older design debt go down, never up', () => {
        const all = files('components').filter((file) => !file.startsWith(join('components', 'dev'))).map((file) => stripComments(src(file))).join('\n');
        const debt = {
            halfPixelFonts: count(all, HALF_PIXEL_FONT),
            fontsUnder11: count(all, TINY_FONT),
            amberLiterals: count(all, AMBER),
            halfPixelRadii: count(all, /borderRadius:\s*\d+\.\d+/g),
            distinctHexColors: new Set((all.match(/#[0-9a-f]{6}\b/gi) ?? []).map((hex) => hex.toUpperCase())).size,
        };
        const CEILING = { halfPixelFonts: 469, fontsUnder11: 64, amberLiterals: 29, halfPixelRadii: 17, distinctHexColors: 301 };
        for (const key of Object.keys(CEILING) as Array<keyof typeof CEILING>) {
            expect(debt[key], `${key}: use components/ui/tokens instead of adding another`).toBeLessThanOrEqual(CEILING[key]);
        }
    });

    it('never sets small text in raw amber, which is only 3.2:1 on white', () => {
        const offenders = files('components').concat(files('app')).filter((file) => !file.includes(join('app', '(app)', 'dev')))
            .filter((file) => count(stripComments(src(file)), AMBER_TEXT) > 0);
        expect(offenders).toEqual([]);
    });
});
