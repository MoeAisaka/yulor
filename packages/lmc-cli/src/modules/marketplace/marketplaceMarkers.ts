/**
 * Side-effect-free managed Markdown fence markers shared between `sharedUserEnv`
 * and `marketplaceRuntime`. Keeping these constants free of logger/configuration
 * imports avoids eager initialization crashes in lightweight unit-test mocks.
 */
export const MARKETPLACE_CATALOG_BEGIN = '<!-- YULOR-MARKETPLACE-CATALOG BEGIN -->';
export const MARKETPLACE_CATALOG_END = '<!-- YULOR-MARKETPLACE-CATALOG END -->';
export const PINNED_CONTEXTS_BEGIN = '<!-- YULOR-PINNED-CONTEXTS BEGIN -->';
export const PINNED_CONTEXTS_END = '<!-- YULOR-PINNED-CONTEXTS END -->';
export const AI_PERSONALIZATION_BEGIN = '<!-- YULOR-AI-PERSONALIZATION BEGIN -->';
export const AI_PERSONALIZATION_END = '<!-- YULOR-AI-PERSONALIZATION END -->';
