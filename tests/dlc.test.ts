import { describe, expect, it } from 'vitest'
import { gameFor } from '../src/data/game.ts'
import { type GenerateResult, generate } from '../src/engine/generate.ts'
import { type Settings, recipesFor } from '../src/engine/settings.ts'
import { lostProducts, settings } from './util.ts'

const [DLC, BASE] = [gameFor(true), gameFor(false)]
const inputs = (data: typeof DLC, recipe: string) => Object.fromEntries(data.recipes[recipe].in.map((i) => [i.id, i.amount]))
const base = (target: string, rate: number, extra: Partial<Settings> = {}): GenerateResult =>
    generate(settings(target, rate, { spaceAge: false, workLimit: 200_000, ...extra }), BASE)

describe('game data', () => {
    it('has the recipes the expansion changes, both ways', () => {
        expect(inputs(BASE, 'artillery-shell')).toEqual({ 'explosive-cannon-shell': 4, radar: 1, explosives: 8 })
        expect(inputs(DLC, 'artillery-shell')).toEqual({ 'tungsten-plate': 4, calcite: 1, radar: 1, explosives: 8 })
        expect(inputs(BASE, 'productivity-module-3')).not.toHaveProperty('biter-egg')
        expect(inputs(DLC, 'productivity-module-3')).toHaveProperty('biter-egg')
        expect(inputs(BASE, 'cliff-explosives')).not.toHaveProperty('calcite')
        const differ = Object.keys(BASE.recipes).filter((id) => DLC.recipes[id] && JSON.stringify(inputs(BASE, id)) !== JSON.stringify(inputs(DLC, id)))
        const changed = ['artillery-wagon', 'spidertron', 'cliff-explosives', 'speed-module-3', 'efficiency-module-3', 'productivity-module-3', 'artillery-shell', 'atomic-bomb', 'destroyer-capsule', 'power-armor-mk2', 'personal-roboport-mk2-equipment', 'artillery-turret']
        expect(differ.filter((id) => !changed.includes(id))).toEqual([])
        expect(changed.filter((id) => !differ.includes(id))).toEqual([])
    })

    it('leaves out what only the expansion has', () => {
        for (const id of ['foundry', 'tungsten-plate', 'turbo-transport-belt', 'calcite']) expect(BASE.items[id], id).toBeUndefined()
        expect(BASE.belts.map((b) => b.belt)).toEqual(['transport-belt', 'fast-transport-belt', 'express-transport-belt'])
        expect(BASE.qualities.length).toBe(1)
        expect(recipesFor('satellite', BASE).length).toBe(1)
        expect(recipesFor('satellite', DLC).length).toBe(0)
    })

    it.each([['with', DLC], ['without', BASE]])('is complete %s the expansion', (_, data) => {
        expect(data.version).toMatch(/^2\.1\./)
        for (const r of Object.values(data.recipes)) {
            for (const io of [...r.in, ...r.out]) expect(data.items[io.id], `${io.id} in ${r.id}`).toBeDefined()
            for (const p of r.producers) expect(data.machines[p], `${p} for ${r.id}`).toBeDefined()
        }
    })

    it('uses the recipe names of Factorio 2.1', () => {
        expect(DLC.recipes['molten-iron']).toBeUndefined()
        // Melting ore, not lava, although neither is named after what it makes.
        expect(recipesFor('molten-iron', DLC)[0].id).toBe('iron-ore-melting')
        expect(recipesFor('molten-copper', DLC)[0].id).toBe('copper-ore-melting')
        expect(DLC.recipes['piercing-shotgun-shell'].out[0].amount).toBe(2)
    })
})

describe('blueprints without the expansion', () => {
    it.each([
        ['artillery-shell', 0.1],
        ['artillery-turret', 0.05],
        ['speed-module-3', 0.02],
        ['destroyer-capsule', 0.1],
        ['utility-science-pack', 0.2],
        ['satellite', 0.002],
    ])('%s', (target, rate) => {
        const r = base(target, rate)
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(lostProducts(r)).toEqual([])
        const used = [...r.built.map((b) => b.machine), ...r.inputs.map((i) => i.item), ...Object.keys(r.stats!.counts)]
        for (const id of used) expect(BASE.items[id], id).toBeDefined()
        const recipes = r.blueprint!.blueprint.entities.flatMap((e) => (e.recipe ? [e.recipe as string] : []))
        for (const id of recipes) expect(BASE.recipes[id], id).toBeDefined()
    })

    it('ignores choices only the expansion has', () => {
        const extra: Partial<Settings> = { moduleDefault: { module: 'speed-module', beacons: 1, beaconModule: 'speed-module' } }
        const plain = base('electronic-circuit', 2, { ...extra, belt: 2 })
        const r = base('electronic-circuit', 2, { ...extra, belt: 3, machineQuality: 4, moduleQuality: 4, machineFor: { 'electronic-circuit': 'electromagnetic-plant' } })
        expect(r.ok, r.error).toBe(true)
        expect(r.belt!.belt).toBe('express-transport-belt')
        expect(JSON.stringify(r.blueprint)).toBe(JSON.stringify(plain.blueprint))
    })

    it('says so when the product does not exist', () => {
        expect(base('foundry', 1).error).toBe('no recipe makes foundry')
    })
})
