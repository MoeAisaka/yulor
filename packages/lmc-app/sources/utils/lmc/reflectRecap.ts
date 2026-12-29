import type { Machine, Session } from '@/sync/storageTypes';
import { stripInlineComposerPrediction } from 'lmc-wire';
import type { Message } from '@/sync/typesMessage';
import { isHiddenSpecialistSession } from './specialistSessionVisibility';

function resolveSessionTitle(session: Session): string {
    const custom = session.customName?.trim();
    if (custom) return custom;
    const summary = session.metadata?.summary?.text?.trim();
    if (summary) return summary;
    const name = session.metadata?.name?.trim();
    if (name) return name;
    const pathTail = session.metadata?.path?.split(/[/\\]/).filter(Boolean).pop();
    return pathTail || session.id;
}

function resolveEngineKey(session: Session): string {
    const flavor = session.metadata?.flavor;
    if (flavor === 'claude' || flavor === 'codex' || flavor === 'agy') return flavor;
    return 'other';
}

function resolveDeviceName(machine: Machine | undefined, fallbackHost: string): string {
    const display = machine?.metadata?.displayName?.trim();
    if (display) return display;
    const host = machine?.metadata?.host?.trim() || fallbackHost.trim();
    return host || 'Unknown device';
}

export type ReflectRangeDays = 7 | 30 | 'all';

export interface ReflectSessionEntry {
    sessionId: string;
    title: string;
    deviceName: string;
    engine: string;
    updatedAt: number;
    messageCount: number;
    latestHighlight: string;
}

export interface ReflectRecap {
    rangeDays: ReflectRangeDays;
    generatedAt: number;
    totalSessions: number;
    activeDays: number;
    byEngine: Record<string, number>;
    byDevice: Record<string, number>;
    entries: ReflectSessionEntry[];
    markdown: string;
}

const ENGINE_LABELS: Record<string, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    agy: 'Antigravity',
    other: 'Other',
};

function dateDayKey(ms: number): string {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function cleanExcerpt(raw: string, maxLen = 140): string {
    const compact = raw
        .replace(/```[\s\S]*?```/g, '[code]')
        .replace(/[#>*_`]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (compact.length <= maxLen) return compact;
    return `${compact.slice(0, maxLen - 1)}…`;
}

function extractLatestHighlight(session: Session, messages: readonly Message[]): string {
    for (const msg of messages) {
        if (msg.kind === 'agent-text' && !msg.isThinking && msg.text.trim()) {
            const cleaned = stripInlineComposerPrediction(msg.text);
            if (cleaned.trim()) return cleanExcerpt(cleaned);
        }
    }
    for (const msg of messages) {
        if (msg.kind === 'user-text' && (msg.displayText || msg.text).trim()) {
            return cleanExcerpt(msg.displayText || msg.text);
        }
    }
    const summary = session.metadata?.summary?.text?.trim();
    if (summary) return cleanExcerpt(summary);
    return session.metadata?.path?.trim() ?? '';
}

export function buildReflectRecap(options: {
    sessions: readonly Session[];
    machines: readonly Machine[];
    sessionMessages: Record<string, { messages?: Message[] } | undefined>;
    rangeDays: ReflectRangeDays;
    nowMs?: number;
    excludedSessionIds?: ReadonlySet<string>;
}): ReflectRecap {
    const nowMs = options.nowMs ?? Date.now();
    const cutoff = options.rangeDays === 'all' ? 0 : nowMs - options.rangeDays * 24 * 60 * 60 * 1000;
    const machineMap = new Map<string, Machine>();
    for (const m of options.machines) {
        machineMap.set(m.id, m);
    }

    const byEngine: Record<string, number> = {};
    const byDevice: Record<string, number> = {};
    const activeDaySet = new Set<string>();
    const entries: ReflectSessionEntry[] = [];

    const candidates = options.sessions
        .filter((s) => !options.excludedSessionIds?.has(s.id) && !isHiddenSpecialistSession(s))
        .filter((s) => (s.updatedAt ?? s.createdAt ?? 0) >= cutoff)
        .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));

    for (const session of candidates) {
        const ts = session.updatedAt ?? session.createdAt ?? nowMs;
        activeDaySet.add(dateDayKey(ts));
        const engineKey = resolveEngineKey(session);
        const engine = ENGINE_LABELS[engineKey] ?? engineKey;
        const machine = session.metadata?.machineId ? machineMap.get(session.metadata.machineId) : undefined;
        const deviceName = resolveDeviceName(machine, session.metadata?.host ?? '');
        byEngine[engine] = (byEngine[engine] ?? 0) + 1;
        byDevice[deviceName] = (byDevice[deviceName] ?? 0) + 1;

        const msgs = options.sessionMessages[session.id]?.messages ?? [];
        entries.push({
            sessionId: session.id,
            title: resolveSessionTitle(session),
            deviceName,
            engine,
            updatedAt: ts,
            messageCount: msgs.length,
            latestHighlight: extractLatestHighlight(session, msgs),
        });
    }

    const rangeLabel = options.rangeDays === 'all'
        ? '全部已加载记录'
        : `近 ${options.rangeDays} 天`;
    const engineSummary = Object.entries(byEngine)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} (${v})`)
        .join(' · ');
    const deviceSummary = Object.entries(byDevice)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} (${v})`)
        .join(' · ');

    const lines: string[] = [
        `# Yulor 工作复盘（${rangeLabel}）`,
        '',
        `- **活跃会话**：${entries.length} 个（覆盖 ${activeDaySet.size} 天）`,
    ];
    if (engineSummary) lines.push(`- **引擎分布**：${engineSummary}`);
    if (deviceSummary) lines.push(`- **设备分布**：${deviceSummary}`);
    lines.push('', '## 重点进展与会话记录', '');

    for (const entry of entries.slice(0, 40)) {
        const day = dateDayKey(entry.updatedAt);
        const detail = entry.latestHighlight ? ` — ${entry.latestHighlight}` : '';
        lines.push(`- **[${day}] ${entry.title}**（${entry.deviceName} · ${entry.engine}）${detail}`);
    }

    return {
        rangeDays: options.rangeDays,
        generatedAt: nowMs,
        totalSessions: entries.length,
        activeDays: activeDaySet.size,
        byEngine,
        byDevice,
        entries,
        markdown: lines.join('\n'),
    };
}
