/** Small request/response wrapper for the self-hosted preview workers. */
export interface WorkerRpcClient {
    call<T>(message: Record<string, unknown>, transfer?: Transferable[], timeoutMs?: number): Promise<T>;
    dispose(): void;
}

interface WorkerReply { id?: number; ok?: boolean; result?: unknown; error?: unknown }

/**
 * Every preview worker speaks `{ id, ok, result }`. A timeout is deliberately
 * destructive: parsing untrusted binary data must not leave a stuck worker
 * consuming memory or CPU in the background.
 */
export function createWorkerClient(worker: Worker): WorkerRpcClient {
    let nextId = 1;
    let disposed = false;
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
    const close = (error = new Error('Preview worker closed')) => {
        if (disposed) return;
        disposed = true;
        worker.terminate();
        for (const request of pending.values()) {
            clearTimeout(request.timer);
            request.reject(error);
        }
        pending.clear();
    };
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
        const reply = event.data;
        if (!reply || typeof reply.id !== 'number') return;
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id);
        clearTimeout(request.timer);
        if (reply.ok) request.resolve(reply.result);
        else request.reject(new Error(typeof reply.error === 'string' ? reply.error : 'Preview worker failed'));
    };
    worker.onerror = () => close(new Error('Preview worker failed'));
    return {
        call<T>(message: Record<string, unknown>, transfer: Transferable[] = [], timeoutMs = 20_000) {
            if (disposed) return Promise.reject(new Error('Preview worker closed'));
            const id = nextId++;
            return new Promise<T>((resolve, reject) => {
                const timer = setTimeout(() => {
                    close(new Error('Preview worker timed out'));
                }, timeoutMs);
                pending.set(id, { resolve, reject, timer });
                try {
                    worker.postMessage({ ...message, id }, transfer);
                } catch (error) {
                    pending.delete(id);
                    clearTimeout(timer);
                    reject(error instanceof Error ? error : new Error('Preview worker request failed'));
                }
            });
        },
        dispose() { close(); },
    };
}
