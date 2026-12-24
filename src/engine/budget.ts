/** Seconds past the limit the search may take to find a first layout at all. */
const graceFor = (limit: number) => Math.min(limit, 10) + 2

/**
 * How far past the limit a search may go: `improve` stops at the limit, `first` looks for the
 * layout asked for through half of the grace period, `last` is the final fallback and has all
 * of it.
 */
export type Stage = 'improve' | 'first' | 'last'

/**
 * How long a search may go on: by the clock, or by router steps when a work limit is given,
 * which gives the same result on any machine.
 */
export class Budget {
    private work = 0
    private start = performance.now()
    private seconds: number
    private maxWork?: number
    private grace: number
    private parent?: Budget
    /** share of the limit the current step may use, so that later ones get their turn */
    share = 1

    constructor(seconds: number, maxWork?: number, grace = graceFor(seconds), parent?: Budget) {
        this.seconds = seconds
        this.maxWork = maxWork
        this.grace = grace
        this.parent = parent
    }

    /** A budget with half of what is left, for one of two searches; its work counts here too. */
    half(): Budget {
        const left = Math.max(0.05, 1 - this.used) / 2
        return new Budget(this.seconds * left, this.maxWork && this.maxWork * left, this.grace / 2, this)
    }

    /** A little time of its own for tidying up a layout found when the limit was already past. */
    extra(): Budget {
        return new Budget(Math.min(2, this.seconds * 0.3), this.maxWork && this.maxWork * 0.3, 0, this)
    }

    spend(steps: number) {
        this.work += steps
        this.parent?.spend(steps)
    }

    /** Fraction of the limit used up. */
    get used() {
        return this.maxWork !== undefined ? this.work / this.maxWork : (performance.now() - this.start) / 1000 / this.seconds
    }

    get over() {
        return this.used >= this.share
    }

    past(stage: Stage) {
        if (stage === 'improve') return this.over
        const share = stage === 'first' ? 0.5 : 1
        return this.used >= 1 + (share * this.grace) / this.seconds
    }
}
