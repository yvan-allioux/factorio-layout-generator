/**
 * Exact rational numbers on bigint, so machine counts like 3/2 do not drift into 1.4999999.
 * Same idea as factoriolab's src/rational/rational.ts (MIT), reduced to what the solver needs.
 */
const gcd = (a: bigint, b: bigint): bigint => {
    a = a < 0n ? -a : a
    b = b < 0n ? -b : b
    while (b) [a, b] = [b, a % b]
    return a
}

export class Rational {
    readonly p: bigint
    readonly q: bigint

    constructor(p: bigint, q: bigint = 1n) {
        if (q === 0n) throw new Error('division by zero')
        if (q < 0n) {
            p = -p
            q = -q
        }
        const g = gcd(p, q) || 1n
        this.p = p / g
        this.q = q / g
    }

    static from(x: number | Rational): Rational {
        if (x instanceof Rational) return x
        if (Number.isInteger(x)) return new Rational(BigInt(x))
        // Exact decimal conversion: data values are short decimals like 0.75 or 1.25.
        const s = x.toString()
        if (s.includes('e')) {
            const scale = 1e9
            return new Rational(BigInt(Math.round(x * scale)), BigInt(scale))
        }
        const [int, frac = ''] = s.split('.')
        const q = 10n ** BigInt(frac.length)
        return new Rational(BigInt(int + frac), q)
    }

    add(o: Rational | number): Rational {
        const r = Rational.from(o)
        return new Rational(this.p * r.q + r.p * this.q, this.q * r.q)
    }
    sub(o: Rational | number): Rational {
        const r = Rational.from(o)
        return new Rational(this.p * r.q - r.p * this.q, this.q * r.q)
    }
    mul(o: Rational | number): Rational {
        const r = Rational.from(o)
        return new Rational(this.p * r.p, this.q * r.q)
    }
    div(o: Rational | number): Rational {
        const r = Rational.from(o)
        return new Rational(this.p * r.q, this.q * r.p)
    }
    ceil(): number {
        const d = this.p / this.q
        return Number(this.p % this.q === 0n || this.p < 0n ? d : d + 1n)
    }
    isZero(): boolean {
        return this.p === 0n
    }
    gt(o: Rational | number): boolean {
        const r = Rational.from(o)
        return this.p * r.q > r.p * this.q
    }
    toNumber(): number {
        return Number(this.p) / Number(this.q)
    }
    toString(): string {
        return this.q === 1n ? `${this.p}` : `${this.p}/${this.q}`
    }
}

export const ZERO = new Rational(0n)
