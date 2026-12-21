import { type Dir, DIRS, DX, DY, E, N, S, W, isHorizontal, key, opposite } from './geom.ts'

export type Kind = 'machine' | 'belt' | 'ug' | 'splitter' | 'inserter' | 'pipe' | 'ptg' | 'pole'

export interface FluidConn {
    /** tile just outside the machine where a pipe would connect */
    x: number
    y: number
    /** direction from that outside tile toward the machine */
    side: Dir
    /** fluid carried, or '' for an active box this recipe leaves unused */
    fluid: string
    /** whether the machine takes the fluid in or pushes it out */
    role?: 'in' | 'out'
}

export interface Ent {
    id: number
    name: string
    kind: Kind
    /** top-left tile */
    x: number
    y: number
    w: number
    h: number
    dir: Dir
    recipe?: string
    ugType?: 'input' | 'output'
    /** routing net or block that owns the entity */
    owner?: string
    /** item or fluid carried, for validation and preview */
    item?: string
    /** block belt track role; output tracks are fed by inserters, not belts */
    track?: 'in' | 'out'
    fluidConns?: FluidConn[]
}

export type NewEnt = Omit<Ent, 'id'>

export interface FluidFacing {
    fluid: string
    /** direction from the faced tile toward the entity that faces it */
    side: Dir
    ent: number
}

/** Tile occupancy plus the derived facts the router needs to avoid accidental connections. */
export class Layout {
    ents = new Map<number, Ent>()
    private occ = new Map<string, number>()
    /** tile -> belt-like entities that push items into it */
    private feeds = new Map<string, Set<number>>()
    /** tile -> fluid connections that point at it */
    private fluidFacing = new Map<string, FluidFacing[]>()
    /** tiles covered by an underground pair, per kind and axis */
    private spans = new Map<string, Set<string>>()
    /** tiles only one net may use */
    reserved = new Map<string, string>()
    private nextId = 1

    clone(): Layout {
        const l = new Layout()
        for (const e of this.ents.values()) l.add({ ...e, fluidConns: e.fluidConns?.map((c) => ({ ...c })) }, e.id)
        for (const [k, v] of this.spans) l.spans.set(k, new Set(v))
        l.reserved = new Map(this.reserved)
        l.nextId = this.nextId
        return l
    }

    at(x: number, y: number): Ent | undefined {
        const id = this.occ.get(key(x, y))
        return id === undefined ? undefined : this.ents.get(id)
    }

    isFree(x: number, y: number): boolean {
        return !this.occ.has(key(x, y))
    }

    add(e: NewEnt, forceId?: number): Ent {
        const id = forceId ?? this.nextId++
        if (forceId !== undefined) this.nextId = Math.max(this.nextId, forceId + 1)
        const ent: Ent = { ...e, id }
        for (let dx = 0; dx < e.w; dx++)
            for (let dy = 0; dy < e.h; dy++) {
                const k = key(e.x + dx, e.y + dy)
                const other = this.occ.get(k)
                if (other !== undefined) {
                    const o = this.ents.get(other)!
                    throw new Error(`collision at ${k}: ${e.name} vs ${o.name}`)
                }
            }
        for (let dx = 0; dx < e.w; dx++) for (let dy = 0; dy < e.h; dy++) this.occ.set(key(e.x + dx, e.y + dy), id)
        this.ents.set(id, ent)
        for (const t of beltOutputs(ent)) addTo(this.feeds, key(t.x, t.y), id)
        for (const f of fluidFacings(ent)) {
            const list = this.fluidFacing.get(key(f.x, f.y)) ?? []
            list.push({ fluid: f.fluid, side: f.side, ent: id })
            this.fluidFacing.set(key(f.x, f.y), list)
        }
        return ent
    }

    remove(id: number) {
        const e = this.ents.get(id)
        if (!e) return
        for (let dx = 0; dx < e.w; dx++) for (let dy = 0; dy < e.h; dy++) this.occ.delete(key(e.x + dx, e.y + dy))
        for (const t of beltOutputs(e)) this.feeds.get(key(t.x, t.y))?.delete(id)
        for (const f of fluidFacings(e)) {
            const k = key(f.x, f.y)
            this.fluidFacing.set(
                k,
                (this.fluidFacing.get(k) ?? []).filter((x) => x.ent !== id),
            )
        }
        this.ents.delete(id)
    }

    /** Belt-like entities pushing items into this tile. */
    feeders(x: number, y: number): Ent[] {
        return [...(this.feeds.get(key(x, y)) ?? [])].map((id) => this.ents.get(id)!)
    }

    facing(x: number, y: number): FluidFacing[] {
        return this.fluidFacing.get(key(x, y)) ?? []
    }

    /**
     * Whether a pipe-like entity of `fluid` at (x,y) would connect to a different fluid.
     * `sides` lists the sides the new entity connects on (all four for a plain pipe).
     */
    fluidClash(x: number, y: number, fluid: string, sides: Dir[]): boolean {
        return this.facing(x, y).some((f) => f.fluid !== fluid && sides.includes(f.side))
    }

    spanKey(kind: 'belt' | 'pipe', d: Dir) {
        return `${kind}-${isHorizontal(d) ? 'h' : 'v'}`
    }

    inSpan(kind: 'belt' | 'pipe', d: Dir, x: number, y: number): boolean {
        return this.spans.get(this.spanKey(kind, d))?.has(key(x, y)) ?? false
    }

    addSpan(kind: 'belt' | 'pipe', d: Dir, x0: number, y0: number, len: number) {
        const k = this.spanKey(kind, d)
        const set = this.spans.get(k) ?? new Set<string>()
        for (let i = 0; i <= len; i++) set.add(key(x0 + DX[d] * i, y0 + DY[d] * i))
        this.spans.set(k, set)
    }

    bounds() {
        let x0 = Infinity
        let y0 = Infinity
        let x1 = -Infinity
        let y1 = -Infinity
        for (const e of this.ents.values()) {
            x0 = Math.min(x0, e.x)
            y0 = Math.min(y0, e.y)
            x1 = Math.max(x1, e.x + e.w - 1)
            y1 = Math.max(y1, e.y + e.h - 1)
        }
        return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 }
    }
}

function addTo(m: Map<string, Set<number>>, k: string, id: number) {
    const s = m.get(k) ?? new Set<number>()
    s.add(id)
    m.set(k, s)
}

/** Tiles an entity pushes items into. */
export function beltOutputs(e: Ent | NewEnt): { x: number; y: number }[] {
    if (e.kind === 'belt' || (e.kind === 'ug' && e.ugType === 'output'))
        return [{ x: e.x + DX[e.dir], y: e.y + DY[e.dir] }]
    if (e.kind === 'splitter') {
        const out: { x: number; y: number }[] = []
        for (let dx = 0; dx < e.w; dx++)
            for (let dy = 0; dy < e.h; dy++) out.push({ x: e.x + dx + DX[e.dir], y: e.y + dy + DY[e.dir] })
        return out
    }
    return []
}

/** Tiles a fluid entity connects toward, with the side as seen from that tile. */
export function fluidFacings(e: Ent | NewEnt): { x: number; y: number; side: Dir; fluid: string }[] {
    const fluid = e.item ?? ''
    if (e.kind === 'pipe')
        return DIRS.map((d) => ({ x: e.x + DX[d], y: e.y + DY[d], side: opposite(d), fluid }))
    if (e.kind === 'ptg') return [{ x: e.x + DX[e.dir], y: e.y + DY[e.dir], side: opposite(e.dir), fluid }]
    if (e.kind === 'machine')
        return (e.fluidConns ?? []).map((c) => ({ x: c.x, y: c.y, side: c.side, fluid: c.fluid }))
    return []
}

export const SIDES_ALL: Dir[] = [N, E, S, W]
