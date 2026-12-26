/** Every type of entry is one white model, whatever language its name is in. */
import { Image, type ImageSourcePropType } from 'react-native';
import { HUB_MODEL_ART, type HubModel, type HubModelArt } from './hubModelArt';

export { HUB_PLINTH, HUB_STUDIO } from './hubModelArt';
export type { HubModel } from './hubModelArt';
/** Angles in one turning strip, left to right. */
export const TURN_STEPS = 11;

/** The first that fits wins: “Agent report” is a report, and “Agent console” an agent. */
const WORDS: readonly [HubModel, RegExp][] = [
    ['report', /报告|報告|分析|复盘|復盤|调研|調研|report|analysis|review|research|レポート/i],
    ['agent', /智能体|智能體|助手|\bagents?\b|assistant/i],
    ['skill', /技能|\bskills?\b/i],
    ['algo', /算法|演算法|algorithms?|\balgo\b|machine learning/i],
    ['board', /看板|仪表|儀表|大盘|大盤|dashboard|\bboards?\b|metrics|ダッシュボード/i],
    ['admin', /后台|後台|管理|工具|admin|console|\btools?\b|back ?office|ツール/i],
    ['content', /内容|內容|素材|文档|文檔|知识库|知識庫|content|\bcms\b|\bdocs?\b|document|library|wiki/i],
    ['link', /链接|鏈接|連結|网址|網址|\blinks?\b|bookmark|website|リンク/i],
];
export const modelOf = (type: string): HubModel => WORDS.find(([, words]) => words.test(type))?.[0] ?? 'kit';
export const modelArt = (type: string): HubModelArt => HUB_MODEL_ART[modelOf(type)];

/** A bundled picture's address, for what is drawn on a canvas. */
export function artUri(source: ImageSourcePropType): string | null {
    if (typeof source === 'string') return source;
    if (typeof source === 'object' && !Array.isArray(source)) return source.uri ?? null;
    return (Image as unknown as { resolveAssetSource?: (source: unknown) => { uri?: string } | null }).resolveAssetSource?.(source)?.uri ?? null;
}
