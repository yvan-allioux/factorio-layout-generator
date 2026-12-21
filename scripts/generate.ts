/**
 * CLI: node scripts/generate.ts <item> <rate/s> [--belt N] [--side N|E|S|W] [--assembler 1|2|3] [--column|--row|--width N|--height N] [--time S] [--pin item=T[,T]]... [--no-parallel] [--no-reorder] [--no-di] [--map] [--json]
 * Prints the plan, validation result, an ASCII map and the blueprint string.
 */
import { GAME } from '../src/data/game.ts'
import { ascii } from '../src/engine/ascii.ts'
import { encode } from '../src/engine/blueprint.ts'
import { generate } from '../src/engine/generate.ts'
import { defaultSettings } from '../src/engine/settings.ts'

const args = process.argv.slice(2)
const flag = (f: string) => args.includes(f)
const opt = (f: string) => {
    const i = args.indexOf(f)
    return i >= 0 ? args[i + 1] : undefined
}
const [target = 'electronic-circuit', rate = '1'] = args.filter((a, i) => !a.startsWith('--') && !['--belt', '--side', '--assembler', '--width', '--height', '--time', '--pin'].includes(args[i - 1] ?? ''))
const s = defaultSettings(target, Number(rate))
if (opt('--belt')) s.belt = Number(opt('--belt'))
if (flag('--no-di')) s.directInsertion = false
if (flag('--no-parallel')) s.parallel = false
if (flag('--no-reorder')) s.reorder = false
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
    if (a !== '--pin') return
    const [item, tiles = ''] = (args[i + 1] ?? '').split('=')
    s.pinsOn = true
    s.pins[item] = tiles.split(',').map(Number)
})

const t0 = performance.now()
const r = generate(s, GAME)
const ms = (performance.now() - t0).toFixed(0)
if (!r.ok) {
    console.error(`FAILED: ${r.error}`)
    for (const w of r.warnings) console.error(`warn: ${w}`)
    process.exit(1)
}
console.log(`${target} ${rate}/s  belt=${r.belt?.belt}  ${r.stats?.width}x${r.stats?.height}  ${r.stats?.entities} entities  ${ms} ms`)
if (r.copies > 1) console.log(`  ${r.copies} parallel copies at ${Number(rate) / r.copies}/s each`)
for (const m of r.machines) console.log(`  need ${m.exact.toFixed(2)} x ${m.machine} for ${m.recipe}`)
for (const b of r.built) console.log(`  built ${b.count} x ${b.machine} for ${b.recipe}`)
for (const w of r.warnings) console.log(`warn: ${w}`)
for (const i of r.inputs) console.log(`  input ${i.item} at ${i.x},${i.y} facing ${i.dir}, edge tile ${i.tile}`)
if (r.output) console.log(`  output ${r.output.item} at ${r.output.x},${r.output.y} facing ${r.output.dir}`)
console.log(r.validation.length ? `VALIDATION ERRORS:\n  ${r.validation.join('\n  ')}` : 'validation: ok')
if (flag('--map')) console.log(ascii(r.layout!))
if (flag('--json')) console.log(JSON.stringify(r.blueprint))
console.log(await encode(r.blueprint))
