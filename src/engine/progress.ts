/** Least time between two layouts passed on while a search is still running. */
const EVERY_MS = 1000

/**
 * Passes on what a search finds while it is still running, each time better than before. Making a
 * blueprint of a layout takes a little time and improvements come in bursts: the best of the last
 * second is passed on, by the first `tick` after it. Does nothing without a listener.
 */
export class Progress<T> {
    private best = Infinity
    private pending?: T
    private last = -Infinity
    private listener?: (found: T) => void

    constructor(listener?: (found: T) => void) {
        this.listener = listener
    }

    /** What is already known: nothing worse than this is worth passing on. */
    startFrom(value: number) {
        this.best = value
    }

    offer(found: T, value: number) {
        if (!this.listener || value >= this.best) return
        this.best = value
        this.pending = found
        this.tick()
    }

    /** To be called often: passes on what had to wait. */
    tick() {
        if (this.pending === undefined || performance.now() - this.last < EVERY_MS) return
        const found = this.pending
        this.pending = undefined
        this.listener!(found)
        this.last = performance.now()
    }
}
