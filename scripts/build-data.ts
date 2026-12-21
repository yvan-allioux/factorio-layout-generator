/**
 * Builds src/data/game.json from two sibling checkouts:
 *  - factoriolab: recipe list with Space Age producers, item names, icon atlas coordinates
 *  - factorio-blueprint-editor exporter dump: real prototype geometry and ingredient order
 *
 * factoriolab is the authority for "which machine can craft what" because the FBE dump
 * carries base-game crafting_categories only. The FBE dump is the authority for geometry
 * and for ingredient order, which decides which fluid box a fluid lands in.
 *
 * Usage: node scripts/build-data.ts [factoriolabDir] [fbeDir]
 */
import fs from 'node:fs'
import path from 'node:path'
import type { GameData, MachineData, RecipeData, FluidBoxData } from '../src/data/types.ts'

const root = path.resolve(import.meta.dirname, '..')
const labDir = path.resolve(process.argv[2] ?? path.join(root, '../factoriolab'))
const fbeDir = path.resolve(process.argv[3] ?? path.join(root, '../factorio-blueprint-editor'))

const lab = JSON.parse(fs.readFileSync(path.join(labDir, 'public/data/spa/data.json'), 'utf8'))
const fbe = JSON.parse(
    fs.readFileSync(path.join(fbeDir, 'packages/exporter/data/output/data.json'), 'utf8'),
)

// Machines the layout engine knows how to place. Anything else is treated as unavailable,
// which makes its products fall back to raw inputs.
const SUPPORTED_MACHINES = [
    'assembling-machine-1',
    'assembling-machine-2',
    'assembling-machine-3',
    'chemical-plant',
    'electric-furnace',
    'electromagnetic-plant',
    'foundry',
    'cryogenic-plant',
    'biochamber',
    'centrifuge',
]

const BELT_TIERS = [
    ['transport-belt', 'underground-belt', 'splitter'],
    ['fast-transport-belt', 'fast-underground-belt', 'fast-splitter'],
    ['express-transport-belt', 'express-underground-belt', 'express-splitter'],
    ['turbo-transport-belt', 'turbo-underground-belt', 'turbo-splitter'],
]
const INSERTERS = ['inserter', 'fast-inserter', 'long-handed-inserter', 'bulk-inserter']
const POLES = ['small-electric-pole', 'medium-electric-pole', 'substation']

const ents = fbe.entities as Record<string, any>
const labItems = new Map<string, any>(lab.items.map((i: any) => [i.id, i]))
const labIcons = new Map<string, any>(lab.icons.map((i: any) => [i.id, i]))
const labOrder = new Map<string, number>(lab.items.map((i: any, n: number) => [i.id, n]))
const categories = lab.categories.map((c: any) => ({ id: c.id, name: c.name }))

const sizeOf = (box: number[][]): [number, number] => [
    Math.ceil(box[1][0] - box[0][0]),
    Math.ceil(box[1][1] - box[0][1]),
]

const machines: Record<string, MachineData> = {}
for (const id of SUPPORTED_MACHINES) {
    const e = ents[id]
    const li = labItems.get(id)
    if (!e || !li?.machine) throw new Error(`missing machine ${id}`)
    const [w, h] = sizeOf(e.collision_box)
    if (w !== h) throw new Error(`non-square machine ${id}`)
    const fluidBoxes: FluidBoxData[] = (e.fluid_boxes ?? []).map((fb: any) => ({
        type: fb.production_type,
        conns: fb.pipe_connections
            .filter((c: any) => c.connection_type !== 'underground' && c.position)
            .map((c: any) => ({ x: c.position[0], y: c.position[1], dir: c.direction ?? 0 })),
    }))
    machines[id] = {
        id,
        name: li.name,
        type: e.type,
        size: w,
        speed: li.machine.speed,
        modules: li.machine.modules ?? 0,
        baseProductivity: li.machine.baseEffect?.productivity ?? 0,
        fluidBoxes,
    }
}

const fluids = new Set<string>(
    lab.items.filter((i: any) => i.types?.includes('fluid')).map((i: any) => i.id),
)

const recipes: Record<string, RecipeData> = {}
for (const r of lab.recipes) {
    const producers = ((r.producers ?? []) as string[]).filter((p) => machines[p])
    if (producers.length === 0) continue
    if (!r.out || Object.keys(r.out).length === 0) continue
    if (r.flags?.includes('recycling')) continue
    const fr = fbe.recipes[r.id]
    // Ingredient order from the game dump; amounts from factoriolab (already expanded
    // for probabilities). Fall back to factoriolab order for recipes the dump lacks.
    const order: string[] = fr?.ingredients?.map((i: any) => i.name) ?? Object.keys(r.in ?? {})
    const inIds = Object.keys(r.in ?? {}).sort((a, b) => {
        const ia = order.indexOf(a)
        const ib = order.indexOf(b)
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    })
    const resOrder: string[] = fr?.results?.map((i: any) => i.name) ?? Object.keys(r.out)
    const outIds = Object.keys(r.out).sort((a, b) => resOrder.indexOf(a) - resOrder.indexOf(b))
    recipes[r.id] = {
        id: r.id,
        name: r.name,
        time: r.time,
        producers,
        in: inIds.map((id) => ({ id, amount: r.in[id], fluid: fluids.has(id) })),
        // Catalysts appear in both in and out in factoriolab; keep gross output.
        out: outIds.map((id) => ({ id, amount: r.out[id], fluid: fluids.has(id) })),
        ...(r.disallowedEffects?.includes('productivity') ? { noProductivity: true as const } : {}),
    }
}

// Quality modules are left out: they give mixed qualities, which a belt per item cannot sort.
const QUALITIES = lab.qualities.map((q: any) => ({ id: q.id, name: q.name, level: q.level }))
const perQuality = (o: any, k: string): number[] => QUALITIES.map((q: any) => o.qualityRecord?.[q.id]?.[k] ?? o[k] ?? 0)
const modules: GameData['modules'] = {}
for (const i of lab.items)
    if (i.module && !i.id.startsWith('quality-'))
        modules[i.id] = { id: i.id, name: i.name, speed: perQuality(i.module, 'speed'), productivity: perQuality(i.module, 'productivity') }
const bi = labItems.get('beacon').beacon
const beacon: GameData['beacon'] = {
    id: 'beacon',
    size: bi.size[0],
    range: bi.range,
    modules: bi.modules,
    effectivity: perQuality(bi, 'effectivity'),
    profile: bi.profile.slice(0, 30),
}

const items: GameData['items'] = {}
const touch = (id: string) => {
    if (items[id]) return
    const li = labItems.get(id)
    const ic = labIcons.get(id)
    items[id] = {
        id,
        name: li?.name ?? fbe.items[id]?.localised_name ?? id,
        fluid: fluids.has(id),
        icon: ic ? [ic.x, ic.y] : undefined,
        color: ic?.color,
        // Inventory-style grouping in the picker: tab, row within the tab, order in the row.
        category: li?.category ?? 'other',
        row: li?.row ?? 0,
        order: labOrder.get(id) ?? 9999,
    }
}
for (const r of Object.values(recipes)) for (const io of [...r.in, ...r.out]) touch(io.id)
for (const id of [
    ...SUPPORTED_MACHINES,
    ...BELT_TIERS.flat(),
    ...INSERTERS,
    ...POLES,
    ...Object.keys(modules),
    'beacon',
    'pipe',
    'pipe-to-ground',
])
    touch(id)

const belts: GameData['belts'] = BELT_TIERS.map(([belt, ug, splitter]) => ({
    belt,
    underground: ug,
    splitter,
    // items/s for a full belt: speed (tiles/tick) * 60 ticks * 8 items per tile
    speed: Math.round(ents[belt].speed * 480 * 1000) / 1000,
    ugMax: ents[ug].max_distance,
}))

const inserters: GameData['inserters'] = {}
for (const id of INSERTERS) {
    const e = ents[id]
    inserters[id] = {
        id,
        rotation: e.rotation_speed,
        pickup: e.pickup_position,
        drop: e.insert_position,
        bulk: !!e.bulk,
    }
}

const poles: GameData['poles'] = {}
for (const id of POLES) {
    const e = ents[id]
    poles[id] = {
        id,
        size: sizeOf(e.collision_box)[0],
        supply: e.supply_area_distance,
        wire: e.maximum_wire_distance,
    }
}

const ptg = ents['pipe-to-ground'].fluid_box.pipe_connections.find(
    (c: any) => c.connection_type === 'underground',
)

const data: GameData = {
    categories,
    items,
    recipes,
    machines,
    belts,
    inserters,
    poles,
    modules,
    beacon,
    qualities: QUALITIES,
    ptgMax: ptg.max_underground_distance,
}

fs.writeFileSync(path.join(root, 'src/data/game.json'), JSON.stringify(data))
fs.copyFileSync(path.join(labDir, 'public/data/spa/icons.webp'), path.join(root, 'public/icons.webp'))
console.log(
    `game.json: ${Object.keys(recipes).length} recipes, ${Object.keys(items).length} items, ${Object.keys(machines).length} machines`,
)
