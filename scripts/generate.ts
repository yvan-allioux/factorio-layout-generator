/**
 * CLI: node scripts/generate.ts <item> <rate/s> [<item> <rate/s>]... [--belt N] [--side N|E|S|W] [--assembler 1|2|3] [--column|--row|--width N|--height N] [--time S] [--pin item=T[,T]]... [--out item=T[,T]]... [--recipe item=recipe]... [--module id] [--beacons 0|1|2] [--beacon-module id] [--quality id] [--no-dlc] [--split|--copies|--no-parallel] [--work steps] [--variant N] [--no-reorder] [--size-only] [--no-di] [--map] [--json]
 * Prints the plan, validation result, an ASCII map and the blueprint string.
 */
import { gameFor } from '../src/data/game.ts'
import { ascii } from '../src/engine/ascii.ts'
import { encode } from '../src/engine/blueprint.ts'
import { generate } from '../src/engine/generate.ts'
import { defaultSettings, productsOf } from '../src/engine/settings.ts'

const args = process.argv.slice(2)
const flag = (f: string) => args.includes(f)
const opt = (f: string) => {
    const i = args.indexOf(f)
    return i >= 0 ? args[i + 1] : undefined
}
const [target = 'electronic-circuit', rate = '1', ...more] = args.filter((a, i) => !a.startsWith('--') && !['--belt', '--side', '--assembler', '--width', '--height', '--time', '--pin', '--out', '--recipe', '--work', '--variant', '--module', '--beacons', '--beacon-module', '--quality'].includes(args[i - 1] ?? ''))
const s = defaultSettings(target, Number(rate))
// Some recipes differ in a game without the Space Age expansion.
if (flag('--no-dlc')) s.spaceAge = false
const GAME = gameFor(s.spaceAge)
for (let i = 0; i < more.length; i += 2) s.extras.push({ item: more[i], rate: Number(more[i + 1] ?? 1) })
if (opt('--belt')) s.belt = Number(opt('--belt'))
if (flag('--no-di')) s.directInsertion = false
if (flag('--no-parallel')) s.saturated = 'off'
if (flag('--copies')) s.saturated = 'copies'
if (flag('--split')) s.saturated = 'split'
if (opt('--work')) s.workLimit = Number(opt('--work'))
if (opt('--variant')) s.variant = Number(opt('--variant'))
if (opt('--module')) s.moduleDefault.module = opt('--module')!
if (opt('--beacons')) s.moduleDefault.beacons = Number(opt('--beacons')) as 0 | 1 | 2
if (opt('--beacon-module')) s.moduleDefault.beaconModule = opt('--beacon-module')!
if (opt('--quality')) s.machineQuality = s.moduleQuality = GAME.qualities.findIndex((q) => q.id === opt('--quality'))
if (flag('--no-reorder')) s.reorder = false
if (flag('--size-only')) s.sizeOnly = true
if (flag('--column')) s.arrangement = 'column'
if (flag('--row')) s.arrangement = 'row'
for (const axis of ['width', 'height'] as const)
    if (opt(`--${axis}`)) {
        s.arrangement = 'custom'
        s.custom = { axis, size: Number(opt(`--${axis}`)) }
    }
if (opt('--side')) s.inputSide = opt('--side') as typeof s.inputSide
if (opt('--assembler')) s.assembler = `assembling-machine-${opt('--assembler')}`
if (opt('--time')) s.timeLimit = Number(opt('--time'))
args.forEach((a, i) => {
    if (a === '--recipe') {
        const [item, recipe] = (args[i + 1] ?? '').split('=')
        s.recipeFor[item] = recipe
    }
    if (a !== '--pin' && a !== '--out') return
    const [item, list = ''] = (args[i + 1] ?? '').split('=')
    const tiles = list.split(',').map(Number)
    if (a === '--pin') {
        s.pinsOn = true
        s.pins[item] = tiles
    } else {
        s.outsOn = true
        s.outs[item] = tiles
    }
})

const t0 = performance.now()
const r = generate(s, GAME)
const ms = (performance.now() - t0).toFixed(0)
if (!r.ok) {
    console.error(`FAILED: ${r.error}`)
    for (const w of r.warnings) console.error(`warn: ${w}`)
    process.exit(1)
}
console.log(`${productsOf(s).map((p) => `${p.item} ${p.rate}/s`).join(' + ')}  belt=${r.belt?.belt}  ${r.stats?.width}x${r.stats?.height}  ${r.stats?.entities} entities  ${ms} ms`)
if (r.copies > 1) console.log(`  ${r.copies} parallel copies at 1/${r.copies} of the rate each`)
for (const m of r.machines) console.log(`  need ${m.exact.toFixed(2)} x ${m.machine} for ${m.recipe}`)
for (const b of r.built) console.log(`  built ${b.count} x ${b.machine} for ${b.recipe}`)
for (const w of r.warnings) console.log(`warn: ${w}`)
for (const i of r.inputs) console.log(`  input ${i.item} at ${i.x},${i.y} facing ${i.dir}, edge tile ${i.tile}`)
for (const o of r.outputs ?? []) console.log(`  output ${o.item} at ${o.x},${o.y} facing ${o.dir}, edge tile ${o.tile}`)
console.log(r.validation.length ? `VALIDATION ERRORS:\n  ${r.validation.join('\n  ')}` : 'validation: ok')
if (flag('--map')) console.log(ascii(r.layout!))
if (flag('--json')) console.log(JSON.stringify(r.blueprint))
console.log(await encode(r.blueprint))
