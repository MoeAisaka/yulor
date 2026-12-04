/**
 * Side-effect-free managed Markdown fence markers for Marketplace prompt blocks.
 * Keeping these constants free of logger/configuration imports avoids eager
 * initialization crashes in lightweight unit-test mocks.
 */
export const MARKETPLACE_CATALOG_BEGIN = '<!-- YULOR-MARKETPLACE-CATALOG BEGIN -->';
export const MARKETPLACE_CATALOG_END = '<!-- YULOR-MARKETPLACE-CATALOG END -->';
export const PINNED_CONTEXTS_BEGIN = '<!-- YULOR-PINNED-CONTEXTS BEGIN -->';
export const PINNED_CONTEXTS_END = '<!-- YULOR-PINNED-CONTEXTS END -->';
