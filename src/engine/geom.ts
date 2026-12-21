/** Factorio 2.0 uses 16 directions; only the 4 cardinal ones matter here. */
export type Dir = 0 | 4 | 8 | 12
export const N: Dir = 0
export const E: Dir = 4
export const S: Dir = 8
export const W: Dir = 12
export const DIRS: Dir[] = [N, E, S, W]

export const DX: Record<Dir, number> = { 0: 0, 4: 1, 8: 0, 12: -1 }
export const DY: Record<Dir, number> = { 0: -1, 4: 0, 8: 1, 12: 0 }

export const opposite = (d: Dir): Dir => ((d + 8) % 16) as Dir
export const cw = (d: Dir): Dir => ((d + 4) % 16) as Dir
export const ccw = (d: Dir): Dir => ((d + 12) % 16) as Dir
export const rotateDir = (d: Dir, by: Dir): Dir => ((d + by) % 16) as Dir
export const isHorizontal = (d: Dir) => d === E || d === W

/** Rotates an offset clockwise by `by` (a multiple of 4), matching Factorio's rotation. */
export function rotate(x: number, y: number, by: Dir): [number, number] {
    let rx = x
    let ry = y
    for (let i = 0; i < by / 4; i++) [rx, ry] = [-ry, rx]
    return [rx + 0, ry + 0]
}

export interface Tile {
    x: number
    y: number
}

/** Tile as one number, for map keys; coordinates stay well within +-32768. */
export const key = (x: number, y: number) => (x + 32768) * 65536 + (y + 32768)
export const step = (t: Tile, d: Dir, n = 1): Tile => ({ x: t.x + DX[d] * n, y: t.y + DY[d] * n })

export function dirBetween(a: Tile, b: Tile): Dir {
    if (b.x > a.x) return E
    if (b.x < a.x) return W
    if (b.y > a.y) return S
    return N
}
