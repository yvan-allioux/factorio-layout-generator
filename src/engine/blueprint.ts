import type { Ent, Layout } from './grid.ts'

/** Factorio packs the version as four 16-bit fields; JS numbers hold it exactly. */
export const factorioVersion = (main = 2, major = 0, minor = 73) => main * 2 ** 48 + major * 2 ** 32 + minor * 2 ** 16

// defines.wire_connector_id.pole_copper
const POLE_COPPER = 5
// defines.inventory.crafter_modules and beacon_modules
const CRAFTER_MODULES = 4
const BEACON_MODULES = 1
// A blueprint shows four icons at most.
const MAX_ICONS = 4

export interface BlueprintJson {
    blueprint: {
        item: 'blueprint'
        label: string
        icons: { index: number; signal: { type?: string; name: string } }[]
        entities: Record<string, unknown>[]
        wires?: [number, number, number, number][]
        'snap-to-grid'?: { x: number; y: number }
        version: number
    }
}

/**
 * `grid`, when given, becomes the blueprint's snapping grid: entities are placed relative to
 * its corner, so in game the cursor shows that frame and its tiles line up with a bus.
 */
export function toBlueprint(
    layout: Layout,
    wires: [number, number][],
    label: string,
    icons: { type?: string; name: string }[],
    grid?: { x: number; y: number; w: number; h: number },
): BlueprintJson {
    const b = grid ? { x0: grid.x, y0: grid.y } : layout.bounds()
    // Stable order: row-major by position, so the same layout always serialises the same way.
    const ents = [...layout.ents.values()].sort((a, c) => a.y - c.y || a.x - c.x || a.id - c.id)
    const number = new Map<number, number>()
    const entities = ents.map((e, i) => {
        number.set(e.id, i + 1)
        return serializeEntity(e, i + 1, b.x0, b.y0)
    })
    const bw = wires
        .filter(([a, c]) => number.has(a) && number.has(c))
        .map(([a, c]) => [number.get(a)!, POLE_COPPER, number.get(c)!, POLE_COPPER] as [number, number, number, number])
    return {
        blueprint: {
            item: 'blueprint',
            label,
            icons: icons.slice(0, MAX_ICONS).map((signal, i) => ({ index: i + 1, signal })),
            entities,
            ...(bw.length ? { wires: bw } : {}),
            ...(grid ? { 'snap-to-grid': { x: grid.w, y: grid.h } } : {}),
            version: factorioVersion(),
        },
    }
}

function serializeEntity(e: Ent, n: number, ox: number, oy: number): Record<string, unknown> {
    const out: Record<string, unknown> = {
        entity_number: n,
        name: e.name,
        position: { x: e.x - ox + e.w / 2, y: e.y - oy + e.h / 2 },
    }
    if (e.dir) out.direction = e.dir
    if (e.kind === 'ug') out.type = e.ugType
    if (e.recipe) out.recipe = e.recipe
    if (e.quality) out.quality = e.quality
    if (e.modules) {
        const { name, count, quality } = e.modules
        const inventory = e.kind === 'beacon' ? BEACON_MODULES : CRAFTER_MODULES
        out.items = [
            {
                id: { name, ...(quality ? { quality } : {}) },
                items: { in_inventory: Array.from({ length: count }, (_, stack) => ({ inventory, stack })) },
            },
        ]
    }
    return out
}

function bytesToBase64(bytes: Uint8Array): string {
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
}

function base64ToBytes(b64: string): Uint8Array {
    const s = atob(b64)
    const out = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
    return out
}

/** Same scheme as the game and FBE's bpString.ts: '0' + base64(zlib deflate(json)). */
export async function encode(json: unknown): Promise<string> {
    const stream = new Blob([JSON.stringify(json)]).stream().pipeThrough(new CompressionStream('deflate'))
    return '0' + bytesToBase64(new Uint8Array(await new Response(stream).arrayBuffer()))
}

export async function decode(str: string): Promise<unknown> {
    const s = str.trim()
    if (s[0] !== '0') throw new Error('unsupported blueprint string version')
    const stream = new Blob([base64ToBytes(s.slice(1)) as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))
    return JSON.parse(await new Response(stream).text())
}
