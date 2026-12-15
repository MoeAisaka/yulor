import { runtimeRelease } from './managedRuntime';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ModelCatalogsSchema, findCatalogModel, type ModelCatalogs } from 'lmc-wire';
import { configuration } from '@/configuration';
import { readPoeSettings } from './poe';

export const modelCatalogPath = () => join(configuration.lmcHomeDir, 'model-catalogs.json');
export function readModelCatalogs(): ModelCatalogs {
    try {
        const catalogs = ModelCatalogsSchema.parse(JSON.parse(readFileSync(modelCatalogPath(), 'utf8')));
        try {
            if ((catalogs.claude?.source === 'poe') !== !!readPoeSettings()?.enabled) delete catalogs.claude;
        } catch { delete catalogs.claude; } // A broken Claude connector cannot hide Codex's catalog.
        return catalogs;
    }
    catch { return {}; }
}
export function cachedModel(engine: 'claude' | 'codex', model: string | null | undefined) {
    const catalog = readModelCatalogs()[engine];
    const release = runtimeRelease(engine);
    if (release && catalog?.runtimeVersion !== release.version) return undefined;
    return findCatalogModel(catalog, model);
}

/** Resolve the live discovered default model when the cached catalog matches the active runtime release. */
export function cachedDefaultModel(engine: 'claude' | 'codex', fallback: string): string {
    const catalog = readModelCatalogs()[engine];
    const release = runtimeRelease(engine);
    if (!catalog || (release && catalog.runtimeVersion !== release.version)) return fallback;
    const preferred = catalog.models.find((m) => m.isDefault);
    const id = preferred?.id?.trim();
    if (!id) return fallback;
    if (engine === 'codex' && id.startsWith('claude-')) return fallback;
    return id;
}

/** Adapt an implicit default only. Explicit user choices are validated separately. */
export function cachedDefaultEffort(engine: 'claude' | 'codex', model: string | undefined, preferred: string): string | undefined {
    const entry = cachedModel(engine, model);
    if (!entry?.efforts) return preferred;
    if (entry.efforts.includes(preferred)) return preferred;
    return entry.defaultEffort && entry.efforts.includes(entry.defaultEffort) ? entry.defaultEffort : entry.efforts[0];
}
