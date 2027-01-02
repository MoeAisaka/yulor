/** One per authenticated session and poll endpoint. Keep a sparse recovery
 * probe for restored sessions and older centers, without ever treating a
 * missing session as revocation, successful delivery, or an empty inbox. */
export class MissingSessionBackoff {
    private misses = 0;
    private retryAt = 0;

    get paused() { return Date.now() < this.retryAt; }

    reset() {
        this.misses = this.retryAt = 0;
    }

    record(status?: number): number {
        if (status !== 404) {
            this.reset();
            return 0;
        }
        this.misses = Math.min(7, this.misses + 1);
        const minutes = this.misses === 7 ? 60 : Math.min(15, 2 ** (this.misses - 1));
        const delay = minutes * 60_000;
        this.retryAt = Date.now() + delay;
        return delay;
    }
}
