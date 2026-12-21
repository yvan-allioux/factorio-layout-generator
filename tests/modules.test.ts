import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { recipesFor } from '../src/engine/settings.ts'
import { solve } from '../src/engine/solve.ts'
import { builtOf, make, settings } from './util.ts'

const setup = (module: string, beacons: 0 | 1 | 2 = 0, beaconModule = 'speed-module-3') => ({ module, beacons, beaconModule })
type Entity = { name: string; quality?: string; items?: { id: { name: string; quality?: string }; items: { in_inventory: { inventory: number; stack: number }[] } }[] }
const entities = (r: ReturnType<typeof make>, name: string) => (r.blueprint!.blueprint.entities as unknown as Entity[]).filter((e) => e.name === name)

describe('modules', () => {
    it('counts speed and productivity as the game does', () => {
        // Assembling machine 3 with 4 productivity modules 3: speed 1.25 x (1 - 0.6), output x 1.4.
        const sol = solve(settings('electronic-circuit', 1, { moduleDefault: setup('productivity-module-3') }), GAME)
        const n = sol.nodes.get('electronic-circuit')!
        expect(n.stats.speedWith(0)).toBe(0.5)
        expect(n.outPer.toNumber()).toBe(1.4)
        expect(n.machines.toNumber()).toBeCloseTo((0.5 / 0.5) / 1.4)
        expect(sol.raw.get('iron-plate')!.toNumber()).toBeCloseTo(1 / 1.4)
        // Cable: 3 per circuit craft, 2 x 1.4 per cable craft.
        expect(sol.raw.get('copper-plate')!.toNumber()).toBeCloseTo((3 / 1.4) / 2.8)
    })

    it('applies the built-in productivity of the electromagnetic plant', () => {
        const sol = solve(settings('electronic-circuit', 3, { machineFor: { 'electronic-circuit': 'electromagnetic-plant' } }), GAME)
        expect(sol.nodes.get('electronic-circuit')!.crafts.toNumber()).toBe(2)
        expect(sol.raw.get('iron-plate')!.toNumber()).toBe(2)
    })

    it('leaves recipes that refuse productivity without modules', () => {
        const s = settings('assembling-machine-2', 1, { moduleDefault: setup('productivity-module') })
        const sol = solve(s, GAME)
        expect(sol.nodes.get('assembling-machine-2')!.stats.module).toBeUndefined()
        expect(sol.nodes.get('electronic-circuit')!.stats.module?.name).toBe('productivity-module')
    })

    it('stacks beacons with diminishing strength, better with quality', () => {
        const stats = (machineQuality: number, moduleQuality: number) =>
            solve(settings('iron-gear-wheel', 1, { moduleDefault: setup('', 2), machineQuality, moduleQuality }), GAME).nodes.get('iron-gear-wheel')!.stats
        // One beacon: 2 modules x 0.5 x 1.5 = +150 %; four: 4 x 0.5 x 150 % = +300 %.
        expect(stats(0, 0).speedWith(1)).toBeCloseTo(1.25 * 2.5)
        expect(stats(0, 0).speedWith(4)).toBeCloseTo(1.25 * 4)
        // Legendary: machine 1.25 x 2.5, beacon 2.5, module 1.25.
        expect(stats(4, 4).speedWith(1)).toBeCloseTo(1.25 * 2.5 * (1 + 2 * 1.25 * 2.5))
    })

    it('writes modules and quality into the blueprint', () => {
        const r = make('electronic-circuit', 2, { moduleDefault: setup('productivity-module-2'), machineQuality: 2, moduleQuality: 4 })
        expect(r.validation).toEqual([])
        const m = entities(r, 'assembling-machine-3')[0]
        expect(m.quality).toBe('rare')
        expect(m.items).toEqual([
            { id: { name: 'productivity-module-2', quality: 'legendary' }, items: { in_inventory: [0, 1, 2, 3].map((stack) => ({ inventory: 4, stack })) } },
        ])
    })

    it('takes a setup per recipe over the default one', () => {
        const r = make('electronic-circuit', 2, { moduleDefault: setup('speed-module'), moduleFor: { 'copper-cable': setup('') } })
        const withModules = entities(r, 'assembling-machine-3').filter((e) => e.items).length
        expect(withModules).toBe(builtOf(r, 'electronic-circuit'))
    })
})

describe('beacons', () => {
    it.each(['electronic-circuit', 'advanced-circuit', 'iron-gear-wheel', 'plastic-bar'])('reach the machines of %s and cut their number', (target) => {
        const plain = make(target, 6)
        const r = make(target, 6, { moduleDefault: setup('', 2) })
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(builtOf(r, target)).toBeLessThan(builtOf(plain, target))
        const block = r.blocks.find((b) => b.spec.main.recipe.id === target)!
        const beacons = block.ents.filter((e) => e.kind === 'beacon')
        const machines = block.ents.filter((e) => e.kind === 'machine')
        expect(beacons.length).toBeGreaterThan(0)
        // Recomputed from the entities: speed of each machine from the beacons whose area touches it.
        const reach = GAME.beacon.range
        const speed = machines.map((m) =>
            block.spec.main.stats.speedWith(
                beacons.filter((b) => b.x - reach < m.x + m.w && b.x + b.w + reach > m.x && b.y - reach < m.y + m.h && b.y + b.h + reach > m.y).length,
            ),
        )
        const crafts = speed.reduce((a, v) => a + v, 0) / block.spec.main.recipe.time
        expect(crafts).toBeGreaterThanOrEqual(block.spec.main.crafts * (1 - 1e-6))
    })

    it('writes beacon modules in the beacon inventory', () => {
        const b = entities(make('iron-gear-wheel', 5, { moduleDefault: setup('', 1, 'speed-module-2') }), 'beacon')[0]
        expect(b.items![0].id.name).toBe('speed-module-2')
        expect(b.items![0].items.in_inventory.map((i) => i.inventory)).toEqual([1, 1])
    })
})

describe('recipe choice', () => {
    it('builds with the chosen recipe', () => {
        const id = 'casting-iron-gear-wheel'
        expect(recipesFor('iron-gear-wheel', GAME).map((r) => r.id)).toContain(id)
        const raw = ['molten-iron']
        const r = make('iron-gear-wheel', 2, { raw, recipeFor: { 'iron-gear-wheel': id } })
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.built[0].machine).toBe('foundry')
        expect(r.inputs.map((i) => i.item)).toContain('molten-iron')
    })

    it('ignores a choice that does not make the item', () => {
        const r = make('iron-gear-wheel', 2, { recipeFor: { 'iron-gear-wheel': 'copper-cable' } })
        expect(r.machines[0].recipe).toBe('iron-gear-wheel')
    })
})
