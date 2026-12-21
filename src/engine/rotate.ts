import { type Dir, rotateDir } from './geom.ts'
import { Layout } from './grid.ts'
import type { Side } from './settings.ts'

/** Quarter turns clockwise that move the west (input) edge onto `side`. */
export const QUARTERS: Record<Side, number> = { W: 0, N: 1, E: 2, S: 3 }

/** Rotates a tile-aligned rectangle clockwise by quarter turns about the origin. */
export function rotateRect(x: number, y: number, w: number, h: number, q: number) {
    let cx = x + w / 2
    let cy = y + h / 2
    let rw = w
    let rh = h
    for (let i = 0; i < q; i++) {
        ;[cx, cy] = [-cy, cx]
        ;[rw, rh] = [rh, rw]
    }
    return { x: cx - rw / 2, y: cy - rh / 2, w: rw, h: rh }
}

export const rotateD = (d: Dir, q: number) => rotateDir(d, ((q * 4) % 16) as Dir)

/**
 * Turns the whole finished layout. Entity ids are kept so pole wires still match; Factorio
 * rotates fluid box connections with the entity direction, so only positions and
 * directions change.
 */
export function rotateLayout(src: Layout, q: number): Layout {
    if (q % 4 === 0) return src
    const out = new Layout()
    for (const e of src.ents.values()) {
        const r = rotateRect(e.x, e.y, e.w, e.h, q)
        out.add(
            {
                ...e,
                ...r,
                dir: rotateD(e.dir, q),
                fluidConns: e.fluidConns?.map((c) => {
                    const t = rotateRect(c.x, c.y, 1, 1, q)
                    return { ...c, x: t.x, y: t.y, side: rotateD(c.side, q) }
                }),
            },
            e.id,
        )
    }
    return out
}
