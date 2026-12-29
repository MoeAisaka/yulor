import { GLOBAL_BODY_LIMIT } from '@/app/api/bodyLimits';
import { canonicalPageRedirect } from '@/lmc/canonicalPageOrigin';
import fastify from "fastify";
import { trustedProxies } from "@/lmc/trustedProxies";
import { isProduction, log, logger } from "@/utils/log";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { onShutdown } from "@/utils/shutdown";
import { Fastify } from "./types";
import { lmcAuthRoutes } from "@/lmc/routes";
import { lmcAgentMailRoutes } from "@/lmc/agentMail";
import { sessionRoutes } from "./routes/sessionRoutes";
import { connectRoutes } from "./routes/connectRoutes";
import { accountRoutes } from "./routes/accountRoutes";
import { startSocket } from "./socket";
import { machinesRoutes } from "./routes/machinesRoutes";
import { devRoutes } from "./routes/devRoutes";
import { versionRoutes } from "./routes/versionRoutes";
import { artifactsRoutes } from "./routes/artifactsRoutes";
import { accessKeysRoutes } from "./routes/accessKeysRoutes";
import { enableMonitoring } from "./utils/enableMonitoring";
import { enableErrorHandlers } from "./utils/enableErrorHandlers";
import { enableAuthentication } from "./utils/enableAuthentication";
import { userRoutes } from "./routes/userRoutes";
import { feedRoutes } from "./routes/feedRoutes";
import { kvRoutes } from "./routes/kvRoutes";
import { registerAdminOpsRoutes } from "@/lmc/access/adminOpsRoutes";
import {
    registerStaleRefreshMaintenanceRoutes,
    startStaleSessionAutoRefreshScheduler,
} from "@/lmc/access/staleSessionAutoRefresh";
import {
    completeRestartingPlatformNoticeOnStartup,
    registerPlatformNoticeRoutes,
    registerPlatformNoticeShutdownHook,
} from "@/lmc/platformNotice";
import {
    startClusterEgressAutoDrainScheduler,
} from "@/lmc/access/clusterEgressAutoDrain";
import { v3SessionRoutes } from "./routes/v3SessionRoutes";
import { attachmentRoutes } from "./routes/attachmentRoutes";
import { fileAssetRoutes } from "./routes/fileAssetRoutes";
import { fileShareRoutes } from "./routes/fileShareRoutes";
import { projectRoutes } from "./routes/projectRoutes";
import { externalQuotaRoutes } from "./routes/externalQuotaRoutes";
import { pushRoutes } from "./routes/pushRoutes";
import { webPushRoutes } from "./routes/webPushRoutes";
import { isLocalStorage, getLocalFilesDir, readLocalFile } from "@/storage/files";
import { buildResponseCsp } from "./csp";
import { isIsolatedAppsAllowedPath, parseIsolatedAppsHost, resolveIsolatedAppsOrigin } from "@/lmc/resourceHub/isolatedAppsOrigin";
import * as path from "path";
import * as fs from "fs";

export interface StartApiOptions {
    port?: number;
    host?: string;
    staticDir?: string;
    injectHtmlConfig?: Record<string, unknown>;
}

export async function startApi(opts: StartApiOptions = {}) {

    // Configure
    log('Starting API...');

    // Start API
    const app = fastify({
        loggerInstance: logger,
        trustProxy: trustedProxies(),
        disableRequestLogging: isProduction,
        // Small by default; routes that carry large payloads opt in with their own bodyLimit.
        bodyLimit: GLOBAL_BODY_LIMIT,
    });
    app.register(import('@fastify/cors'), {
        origin: process.env.LMC_PUBLIC_ORIGIN || 'http://127.0.0.1:4193',
        allowedHeaders: '*',
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    });

    const mainOriginForGuard = process.env.LMC_PUBLIC_ORIGIN || 'http://127.0.0.1:4193';
    const isolatedAppsOrigin = resolveIsolatedAppsOrigin(mainOriginForGuard);

    // Set on the way in, not in onSend. These values never depend on the
    // payload, and an async onSend that touches headers races a streamed reply
    // — @fastify/static had already begun writing by the time the hook's
    // microtask resolved, and fastify then threw ERR_HTTP_HEADERS_SENT out of
    // the request, killing the process.
    app.addHook('onRequest', async (request, reply) => {
        const parsedAppsHost = parseIsolatedAppsHost(request, isolatedAppsOrigin);
        if (parsedAppsHost) {
            if (!isIsolatedAppsAllowedPath(request.raw.url, parsedAppsHost.kind)) {
                return reply.code(404).send({ error: 'not_found' });
            }
            reply.header('X-Content-Type-Options', 'nosniff');
            reply.header('Referrer-Policy', 'no-referrer');
            return;
        }
        const rawPathOnly = (request.raw.url || '/').split('?', 1)[0];
        if (rawPathOnly === '/_apps-health' || rawPathOnly === '/apps' || rawPathOnly.startsWith('/apps/')) {
            return reply.code(404).send({ error: 'not_found' });
        }
        reply.header('Content-Security-Policy', buildResponseCsp(request.raw.url, process.env.LMC_PUBLIC_ORIGIN));
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('X-Frame-Options', 'DENY');
        reply.header('Referrer-Policy', 'same-origin');
        reply.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    });

    // Required for local-mode attachment uploads (PUT /v1/sessions/:id/attachments/:file).
    // Fastify v5 rejects unknown media types with 415 before reaching the handler.
    app.addContentTypeParser(
        'application/octet-stream',
        { parseAs: 'buffer' },
        (_req, body, done) => done(null, body),
    );

    // Root handler — when not serving a static webapp, return a banner.
    // When serving a static webapp, @fastify/static handles `/` via its index.
    if (!opts.staticDir) {
        app.get('/', function (request, reply) {
            reply.send('Yulor');
        });
    }

    // Create typed provider
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;

    // Enable features
    enableMonitoring(typed);
    enableErrorHandlers(typed, { skipNotFoundHandler: !!opts.staticDir });
    enableAuthentication(typed);

    // Serve local files when using local storage
    if (isLocalStorage()) {
        app.get('/files/*', async function (request, reply) {
            const filePath = (request.params as any)['*'];
            if (typeof filePath !== 'string' || !filePath || filePath.includes('\0') || filePath.includes('\\')) {
                reply.code(403).send('Forbidden');
                return;
            }
            const baseDir = (() => {
                try { return fs.realpathSync(getLocalFilesDir()); } catch { return path.resolve(getLocalFilesDir()); }
            })();
            const fullPath = path.resolve(baseDir, filePath);
            if (!fullPath.startsWith(baseDir + path.sep)) {
                reply.code(403).send('Forbidden');
                return;
            }
            // Only explicitly public local storage prefixes (`avatars/`, `public/`) may be served
            // unauthenticated. Saved files (`assets/`), session attachments (`sessions/`), project
            // avatars (`projects/`), and any future private namespaces stay fail-closed.
            const PUBLIC_LOCAL_FILE_NAMESPACES = ['avatars', 'public'] as const;
            const isPublicLocalPath = (rel: string) =>
                PUBLIC_LOCAL_FILE_NAMESPACES.some((namespace) => rel.startsWith(namespace + path.sep));
            const relative = path.relative(baseDir, fullPath);
            if (!isPublicLocalPath(relative)) {
                return reply.code(404).send('Not found');
            }
            // Verify realpath after symlink resolution so symlinks cannot escape baseDir or public prefixes.
            try {
                const realFull = fs.realpathSync(fullPath);
                if (!realFull.startsWith(baseDir + path.sep)) {
                    return reply.code(403).send('Forbidden');
                }
                const realRel = path.relative(baseDir, realFull);
                if (!isPublicLocalPath(realRel)) {
                    return reply.code(404).send('Not found');
                }
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send('Not found');
                return reply.code(403).send('Forbidden');
            }
            reply.header('Content-Security-Policy', "sandbox; default-src 'none'");
            reply.header('X-Content-Type-Options', 'nosniff');
            try {
                return reply.send(await readLocalFile(relative));
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send('Not found');
                throw error;
            }
        });
    }

    // Routes
    lmcAuthRoutes(app);
    lmcAgentMailRoutes(app);
    sessionRoutes(typed);
    accountRoutes(typed);
    connectRoutes(typed);
    machinesRoutes(typed);
    artifactsRoutes(typed);
    accessKeysRoutes(typed);
    devRoutes(typed);
    versionRoutes(typed);
    userRoutes(typed);
    feedRoutes(typed);
    kvRoutes(typed);
    registerAdminOpsRoutes(typed);
    registerStaleRefreshMaintenanceRoutes(typed);
    registerPlatformNoticeRoutes(typed);
    v3SessionRoutes(typed);
    attachmentRoutes(typed);
    fileAssetRoutes(typed);
    fileShareRoutes(typed);
    projectRoutes(typed);
    externalQuotaRoutes(typed);
    // Session attention events and push tokens: what send_notification and routine alerts post to.
    pushRoutes(typed);
    webPushRoutes(typed);

    // Static webapp (self-host mode)
    if (opts.staticDir) {
        const fastifyStatic = (await import('@fastify/static')).default;
        const safeJsonForScript = (value: unknown) =>
            JSON.stringify(value)
                .replace(/</g, '\\u003c')
                .replace(/>/g, '\\u003e')
                .replace(/&/g, '\\u0026')
                .replace(/\u2028/g, '\\u2028')
                .replace(/\u2029/g, '\\u2029');
        const injectScript = opts.injectHtmlConfig
            ? `<script>window.__HAPPY_CONFIG__ = ${safeJsonForScript(opts.injectHtmlConfig)};</script>`
            : null;
        const resolvedStaticRoot = (() => {
            try { return fs.realpathSync(opts.staticDir!); } catch { return path.resolve(opts.staticDir!); }
        })();
        app.register(fastifyStatic, {
            root: resolvedStaticRoot,
            prefix: '/',
            decorateReply: false,
            cacheControl: false,
            preCompressed: true,
            // SPA fallback — if file not found, serve index.html
            wildcard: true,
            index: false,
            setHeaders: (res, filePath) => {
                // `preCompressed: true` serves `.br` / `.gz` sidecars; always advertise Vary so shared proxies never mix encodings.
                res.setHeader('Vary', 'Accept-Encoding');
                const resolvedFile = (() => {
                    try { return fs.realpathSync(filePath); } catch { return path.resolve(filePath); }
                })();
                const rel = path.relative(resolvedStaticRoot, resolvedFile).split(path.sep).join('/');
                if (
                    rel.startsWith('_expo/')
                    || rel.startsWith('assets/')
                    || rel.startsWith('fonts/')
                    || rel.startsWith('vendor/')
                ) {
                    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
                } else if (!rel.endsWith('.html')) {
                    res.setHeader('Cache-Control', 'public, max-age=86400');
                }
            },
        });
        const sendIndex = async (request: any, reply: any) => {
            const canonical = canonicalPageRedirect(request.headers.host, request.raw.url || '/', process.env.LMC_PUBLIC_ORIGIN);
            if (canonical) return reply.redirect(canonical, 307);
            const indexPath = path.join(opts.staticDir!, 'index.html');
            let source: string;
            try { source = await fs.promises.readFile(indexPath, 'utf8'); } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send({ error: 'Not found' });
                throw error;
            }
            const html = source.replace(/<html\b[^>]*>/i, '<html lang="zh-CN">');
            const injected = injectScript ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${injectScript}`) : html;
            return reply.header('Cache-Control', 'no-cache').type('text/html').send(injected);
        };
        app.get('/', sendIndex);
        app.get('/index.html', sendIndex);
        // SPA fallback: serve index.html for any unmatched GET that looks like a route.
        app.setNotFoundHandler(async (request, reply) => {
            const url = new URL(request.raw.url || '/', 'http://localhost').pathname;
            // Don't fall through for API/socket/files paths
            if (request.method !== 'GET') return reply.code(404).send({ error: 'Not found' });
            if (url.startsWith('/v1') || url.startsWith('/v2') || url.startsWith('/v3') || url.startsWith('/socket') ||
                url.startsWith('/apps/') || url === '/apps' || url === '/_apps-health' ||
                url.startsWith('/files/') || url.startsWith('/_expo/') || url.startsWith('/assets/') || url.startsWith('/vendor/') || path.extname(url) !== '' || url.startsWith('/metrics') || url.startsWith('/health')) {
                return reply.code(404).send({ error: 'Not found' });
            }
            return sendIndex(request, reply);
        });
    }

    // Start HTTP
    const port = opts.port ?? (process.env.PORT ? parseInt(process.env.PORT, 10) : 3005);
    const host = opts.host ?? '0.0.0.0';
    startSocket(typed);
    const stopStaleRefreshScheduler = (!process.env.VITEST && process.env.LMC_DISABLE_STALE_REFRESH_SCHEDULER !== '1')
        ? startStaleSessionAutoRefreshScheduler()
        : null;
    const stopEgressAutoDrainScheduler = (!process.env.VITEST && process.env.LMC_DISABLE_CLUSTER_EGRESS_AUTO_DRAIN !== '1')
        ? startClusterEgressAutoDrainScheduler()
        : null;
    await app.listen({ port, host });
    if (!process.env.VITEST) {
        try {
            completeRestartingPlatformNoticeOnStartup();
        } catch (err) {
            log({ module: 'platform-notice', level: 'error' }, `Failed to complete restarting platform notice on startup: ${err}`);
        }
        registerPlatformNoticeShutdownHook();
    }
    onShutdown('api', async () => {
        stopStaleRefreshScheduler?.();
        stopEgressAutoDrainScheduler?.();
        await app.close();
    });


    // End
    log(`API ready on http://${host}:${port}`);
    return { port: (app.server.address() as { port: number }).port, host, app };
}
