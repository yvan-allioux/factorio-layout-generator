import { type Dir, DIRS, DX, DY, isHorizontal, key, opposite } from './geom.ts'

export type Kind = 'machine' | 'beacon' | 'belt' | 'ug' | 'splitter' | 'inserter' | 'pipe' | 'ptg' | 'pole'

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
    /** the same module in every slot */
    modules?: { name: string; count: number; quality?: string }
    /** building quality, unset when normal */
    quality?: string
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

/** A routed net taken out of a layout: its entities and its underground tiles. */
export interface Piece {
    owner: string
    ents: Ent[]
    spans: { kind: 'belt' | 'pipe'; axis: 'h' | 'v'; k: number }[]
}

/** A layout as plain data: what a worker can send and Layout.from() rebuilds. */
export interface LayoutData {
    ents: Ent[]
    spans: { kind: 'belt' | 'pipe'; axis: 'h' | 'v'; k: number; owner: string }[]
    reserved: [number, string][]
}

export interface FluidFacing {
    fluid: string
    /** direction from the faced tile toward the entity that faces it */
    side: Dir
    ent: number
}

/** Tile occupancy plus the derived facts the router needs to avoid accidental connections. */
export class Layout {
    ents = new Map<number, Ent>()
    private occ = new Map<number, number>()
    /** tile -> belt-like entities that push items into it */
    private feeds = new Map<number, number[]>()
    /** tile -> fluid connections that point at it */
    private fluidFacing = new Map<number, FluidFacing[]>()
    /** tiles covered by an underground pair and the net that owns it, per kind and axis */
    private spans = {
        belt: { h: new Map<number, string>(), v: new Map<number, string>() },
        pipe: { h: new Map<number, string>(), v: new Map<number, string>() },
    }
    /** tiles only one net may use */
    reserved = new Map<number, string>()
    private nextId = 1

    /** Entities are never changed in place, and the lists behind the maps are replaced, not edited. */
    clone(): Layout {
        const l = new Layout()
        l.ents = new Map(this.ents)
        l.occ = new Map(this.occ)
        l.feeds = new Map(this.feeds)
        l.fluidFacing = new Map(this.fluidFacing)
        for (const kind of ['belt', 'pipe'] as const) for (const axis of ['h', 'v'] as const) l.spans[kind][axis] = new Map(this.spans[kind][axis])
        l.reserved = new Map(this.reserved)
        l.nextId = this.nextId
        return l
    }

    toData(): LayoutData {
        const spans: LayoutData['spans'] = []
        for (const kind of ['belt', 'pipe'] as const)
            for (const axis of ['h', 'v'] as const) for (const [k, owner] of this.spans[kind][axis]) spans.push({ kind, axis, k, owner })
        return { ents: [...this.ents.values()], spans, reserved: [...this.reserved] }
    }

    static from(data: LayoutData): Layout {
        const l = new Layout()
        for (const e of data.ents) l.add(e, e.id)
        for (const s of data.spans) l.spans[s.kind][s.axis].set(s.k, s.owner)
        l.reserved = new Map(data.reserved)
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
                    throw new Error(`collision at ${e.x + dx},${e.y + dy}: ${e.name} vs ${o.name}`)
                }
            }
        for (let dx = 0; dx < e.w; dx++) for (let dy = 0; dy < e.h; dy++) this.occ.set(key(e.x + dx, e.y + dy), id)
        this.ents.set(id, ent)
        for (const t of beltOutputs(ent)) {
            const k = key(t.x, t.y)
            this.feeds.set(k, [...(this.feeds.get(k) ?? []), id])
        }
        for (const f of fluidFacings(ent)) {
            const k = key(f.x, f.y)
            this.fluidFacing.set(k, [...(this.fluidFacing.get(k) ?? []), { fluid: f.fluid, side: f.side, ent: id }])
        }
        return ent
    }

    remove(id: number) {
        const e = this.ents.get(id)
        if (!e) return
        for (let dx = 0; dx < e.w; dx++) for (let dy = 0; dy < e.h; dy++) this.occ.delete(key(e.x + dx, e.y + dy))
        for (const t of beltOutputs(e)) {
            const k = key(t.x, t.y)
            this.feeds.set(
                k,
                (this.feeds.get(k) ?? []).filter((x) => x !== id),
            )
        }
        for (const f of fluidFacings(e)) {
            const k = key(f.x, f.y)
            this.fluidFacing.set(
                k,
                (this.fluidFacing.get(k) ?? []).filter((x) => x.ent !== id),
            )
        }
        this.ents.delete(id)
    }

    /** Takes a routed net back out: its entities and its underground spans. */
    removeOwner(owner: string) {
        for (const e of [...this.ents.values()]) if (e.owner === owner) this.remove(e.id)
        for (const byAxis of Object.values(this.spans))
            for (const m of Object.values(byAxis)) for (const [k, o] of m) if (o === owner) m.delete(k)
    }

    /** Takes a routed net out like removeOwner, keeping what restore() needs to put it back. */
    take(owner: string): Piece {
        const piece: Piece = { owner, ents: [...this.ents.values()].filter((e) => e.owner === owner), spans: [] }
        for (const kind of ['belt', 'pipe'] as const)
            for (const axis of ['h', 'v'] as const) for (const [k, o] of this.spans[kind][axis]) if (o === owner) piece.spans.push({ kind, axis, k })
        for (const e of piece.ents) this.remove(e.id)
        for (const s of piece.spans) this.spans[s.kind][s.axis].delete(s.k)
        return piece
    }

    restore(piece: Piece) {
        for (const e of piece.ents) this.add(e, e.id)
        for (const s of piece.spans) this.spans[s.kind][s.axis].set(s.k, piece.owner)
    }

    /** Tiles of all underground pairs, both ends included. */
    buried() {
        const { belt, pipe } = this.spans
        return belt.h.size + belt.v.size + pipe.h.size + pipe.v.size
    }

    /** Belt-like entities pushing items into this tile. */
    feeders(x: number, y: number): Ent[] {
        return (this.feeds.get(key(x, y)) ?? []).map((id) => this.ents.get(id)!)
    }

    hasFeeder(x: number, y: number): boolean {
        return (this.feeds.get(key(x, y))?.length ?? 0) > 0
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

    /** Net whose underground pair passes under (or stands on) this tile along `d`'s axis. */
    spanOwner(kind: 'belt' | 'pipe', d: Dir, x: number, y: number): string | undefined {
        return this.spans[kind][isHorizontal(d) ? 'h' : 'v'].get(key(x, y))
    }

    addSpan(kind: 'belt' | 'pipe', d: Dir, x0: number, y0: number, len: number, owner: string) {
        const m = this.spans[kind][isHorizontal(d) ? 'h' : 'v']
        for (let i = 0; i <= len; i++) m.set(key(x0 + DX[d] * i, y0 + DY[d] * i), owner)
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
