/**
 * In-memory sliding-window token bucket, keyed by an arbitrary string (user id,
 * channel id, ...). Replaces commando's `throttling` option.
 *
 * This throttles for each shard separately. Must be replaced with some sort of IPC
 * if global cross-shard throttling is ever required.
 */
export class RateLimiter {
    private readonly hits = new Map<string, number[]>();

    constructor(
        private readonly max: number,
        private readonly windowMs: number,
    ) {}

    /** Returns true if `key` is over the limit; otherwise records a hit and returns false. */
    isThrottled(key: string): boolean {
        const now = Date.now();
        const hits = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
        if (hits.length >= this.max) {
            this.hits.set(key, hits);
            return true;
        }
        hits.push(now);
        this.hits.set(key, hits);
        return false;
    }
}
