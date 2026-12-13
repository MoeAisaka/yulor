export type AttentionWhat = 'tool_permission' | 'owner_question' | 'desktop_approval';
export type AttentionKind = 'permission' | 'question';
export interface AttentionEvent { kind: AttentionKind; title: string; body: string }
export interface AttentionNotifierOptions {
  title: () => string | undefined;
  send: (event: AttentionEvent) => Promise<unknown>;
  delayMs?: number;
  language?: 'en' | 'zh';
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

const labels = {
  en: { tool_permission: 'This session is waiting for tool approval', owner_question: 'This session has a question for you', desktop_approval: 'This session is waiting for desktop control approval' },
  zh: { tool_permission: '此会话正在等待工具授权', owner_question: '此会话有问题需要您回答', desktop_approval: '此会话正在等待桌面控制授权' },
} as const;

export class AttentionNotifier {
  private readonly pendingItems = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;
  private readonly delay: number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  constructor(private readonly options: AttentionNotifierOptions) {
    this.delay = Math.max(0, options.delayMs ?? 5000);
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
  }
  pending(key: string, item: { kind: AttentionKind; what: AttentionWhat; name?: string }): void {
    if (this.stopped || this.pendingItems.has(key)) return;
    const timer = this.setTimer(() => {
      if (!this.pendingItems.has(key) || this.stopped) return;
      const safeName = typeof item.name === 'string' && item.name.length <= 60 && /^[A-Za-z0-9 ._-]+$/.test(item.name) ? item.name.trim() : '';
      const language = this.options.language ?? 'zh';
      const body = `${labels[language][item.what]}${safeName ? `: ${safeName}` : ''}`;
      try { void Promise.resolve(this.options.send({ kind: item.kind, title: this.options.title()?.trim() || 'Session', body })).catch(() => undefined); } catch {}
    }, this.delay);
    this.pendingItems.set(key, timer);
  }
  settled(key: string): void {
    const timer = this.pendingItems.get(key);
    if (timer !== undefined) this.clearTimer(timer);
    this.pendingItems.delete(key);
  }
  stop(): void {
    this.stopped = true;
    for (const timer of this.pendingItems.values()) this.clearTimer(timer);
    this.pendingItems.clear();
  }
}
