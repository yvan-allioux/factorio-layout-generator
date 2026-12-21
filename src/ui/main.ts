import { GAME } from '../data/game.ts'
import { beaconModules, moduleAllowed, setupOf } from '../engine/effects.ts'
import {
    type Arrangement,
    DEFAULT_RAW,
    type ModuleSetup,
    type Saturated,
    type Settings,
    type Side,
    TIME_LIMIT_MAX,
    TIME_LIMIT_MIN,
    defaultSettings,
    recipesFor,
} from '../engine/settings.ts'
import { iconHtml, onAtlas } from './icons.ts'
import { openPicker } from './picker.ts'
import { Preview } from './preview.ts'
import { type PoolUpdate, SearchPool, defaultThreads } from './pool.ts'
import type { WorkerResponse } from './worker.ts'

const FBE_URL = 'https://fbe.factorygamefan.com/'
const STORE = 'flg-settings-v1'
const THREADS_STORE = 'flg-threads'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

const els = {
    target: $<HTMLButtonElement>('target'),
    rate: $<HTMLInputElement>('rate'),
    unit: $<HTMLSelectElement>('unit'),
    belt: $<HTMLSelectElement>('belt'),
    near: $<HTMLSelectElement>('near'),
    research: $<HTMLSelectElement>('research'),
    bulk: $<HTMLInputElement>('bulk'),
    pole: $<HTMLSelectElement>('pole'),
    di: $<HTMLInputElement>('di'),
    pinsOn: $<HTMLInputElement>('pinsOn'),
    saturated: $<HTMLSelectElement>('saturated'),
    module: $<HTMLSelectElement>('module'),
    beacons: $<HTMLSelectElement>('beacons'),
    beaconModule: $<HTMLSelectElement>('beaconModule'),
    machineQuality: $<HTMLSelectElement>('machineQuality'),
    moduleQuality: $<HTMLSelectElement>('moduleQuality'),
    moduleReset: $<HTMLButtonElement>('moduleReset'),
    recipeReset: $<HTMLButtonElement>('recipeReset'),
    threads: $<HTMLInputElement>('threads'),
    reorder: $<HTMLInputElement>('reorder'),
    pinsHint: $('pinsHint'),
    assembler: $<HTMLSelectElement>('assembler'),
    machineReset: $<HTMLButtonElement>('machineReset'),
    side: $('inputSide'),
    arrangement: $('arrangement'),
    customBox: $('customBox'),
    customW: $<HTMLInputElement>('customW'),
    customH: $<HTMLInputElement>('customH'),
    timeLimit: $<HTMLInputElement>('timeLimit'),
    raw: $('raw'),
    status: $('status'),
    copy: $<HTMLButtonElement>('copy'),
    fbe: $<HTMLButtonElement>('fbe'),
    download: $<HTMLButtonElement>('download'),
    machines: $<HTMLTableElement>('machines'),
    inputs: $<HTMLTableElement>('inputs'),
    messages: $<HTMLUListElement>('messages'),
}

// ---------- item lists ----------
const name = (id: string) => GAME.items[id]?.name ?? GAME.recipes[id]?.name ?? id
const producible = Object.values(GAME.items).filter((i) => recipesFor(i.id, GAME).length > 0)
const icon = (id: string) => iconHtml(id, 20)
const option = (value: string | number, text: string, selected = false) => `<option value="${value}" ${selected ? 'selected' : ''}>${text}</option>`
const moduleOptions = (list: { id: string; name: string }[], selected?: string) => list.map((m) => option(m.id, m.name, m.id === selected)).join('')
els.module.innerHTML = option('', 'None') + moduleOptions(Object.values(GAME.modules))
els.beaconModule.innerHTML = moduleOptions(beaconModules(GAME))
els.machineQuality.innerHTML = els.moduleQuality.innerHTML = GAME.qualities.map((q, i) => option(i, q.name)).join('')
onAtlas(() => {
    syncTarget()
    if (last) renderDetails(last)
})

// ---------- settings state ----------
let settings: Settings = load()

function load(): Settings {
    try {
        const { parallel, ...s } = JSON.parse(localStorage.getItem(STORE) ?? '')
        // Settings saved before the overloaded-belt choice had an on/off switch.
        if (parallel === false) s.saturated ??= 'off'
        return { ...defaultSettings(), ...s }
    } catch {
        return defaultSettings()
    }
}

function save() {
    localStorage.setItem(STORE, JSON.stringify(settings))
}

function syncTarget() {
    els.target.innerHTML = `${iconHtml(settings.target, 32)}<span>${name(settings.target)}</span>`
}

function syncSide() {
    for (const b of els.side.querySelectorAll<HTMLButtonElement>('[data-side]'))
        b.setAttribute('aria-checked', String(b.dataset.side === settings.inputSide))
}

function syncArrangement() {
    for (const b of els.arrangement.querySelectorAll<HTMLButtonElement>('[data-arrangement]'))
        b.setAttribute('aria-checked', String(b.dataset.arrangement === settings.arrangement))
    els.customBox.hidden = settings.arrangement !== 'custom'
    const { axis, size } = settings.custom
    els.customW.value = axis === 'width' ? String(size) : ''
    els.customH.value = axis === 'height' ? String(size) : ''
    // The free side shows what the last layout came to.
    const st = last?.ok ? last.stats : undefined
    els.customW.placeholder = axis === 'height' && st ? `≈ ${st.width}` : 'auto'
    els.customH.placeholder = axis === 'width' && st ? `≈ ${st.height}` : 'auto'
}

function syncForm() {
    syncTarget()
    syncSide()
    syncArrangement()
    els.assembler.value = settings.assembler
    els.rate.value = String(+(settings.rate * Number(els.unit.value)).toFixed(4))
    els.belt.value = String(settings.belt)
    els.near.value = settings.nearInserter
    els.research.value = String(settings.inserterResearch)
    els.bulk.checked = settings.allowBulk
    els.pole.value = settings.pole
    els.di.checked = settings.directInsertion
    els.pinsOn.checked = settings.pinsOn
    els.saturated.value = settings.saturated
    els.module.value = settings.moduleDefault.module
    els.beacons.value = String(settings.moduleDefault.beacons)
    els.beaconModule.value = settings.moduleDefault.beaconModule
    els.machineQuality.value = String(settings.machineQuality)
    els.moduleQuality.value = String(settings.moduleQuality)
    els.threads.value = localStorage.getItem(THREADS_STORE) ?? String(defaultThreads())
    els.reorder.checked = settings.reorder
    els.pinsHint.hidden = !settings.pinsOn
    els.timeLimit.value = String(settings.timeLimit)
    renderRaw()
}

function readForm() {
    const rate = Number(els.rate.value) / Number(els.unit.value)
    if (rate > 0) settings.rate = rate
    settings.belt = els.belt.value === 'auto' ? 'auto' : Number(els.belt.value)
    settings.nearInserter = els.near.value
    settings.inserterResearch = Number(els.research.value)
    settings.allowBulk = els.bulk.checked
    settings.pole = els.pole.value
    settings.directInsertion = els.di.checked
    settings.pinsOn = els.pinsOn.checked
    settings.saturated = els.saturated.value as Saturated
    settings.moduleDefault = {
        module: els.module.value,
        beacons: Number(els.beacons.value) as ModuleSetup['beacons'],
        beaconModule: els.beaconModule.value,
    }
    settings.machineQuality = Number(els.machineQuality.value)
    settings.moduleQuality = Number(els.moduleQuality.value)
    settings.reorder = els.reorder.checked
    els.pinsHint.hidden = !settings.pinsOn
    settings.assembler = els.assembler.value
    const t = Math.round(Number(els.timeLimit.value))
    if (t >= TIME_LIMIT_MIN) settings.timeLimit = Math.min(TIME_LIMIT_MAX, t)
    els.timeLimit.value = String(settings.timeLimit)
}

function renderRaw() {
    els.raw.innerHTML = settings.raw
        .map((id) => `<span class="chip">${icon(id)}${name(id)}<button data-raw="${id}" title="Remove">×</button></span>`)
        .join('')
}

// ---------- search ----------
let last: WorkerResponse | undefined
const preview = new Preview($<HTMLCanvasElement>('canvas'), $('tooltip'))
const pool = new SearchPool(onSearch)

function onSearch({ best, changed, finished, total }: PoolUpdate) {
    if (!best) return
    // A later result only replaces the drawing when it is better.
    if (changed || last !== best) {
        last = best
        renderResult(best)
    }
    if (best.ok) els.status.textContent = `${summary(best)}${finished < total ? ` · still improving (${finished}/${total} searches done)` : total > 1 ? ` · best of ${total} searches` : ''}`
}

let timer: number | undefined
function run() {
    readForm()
    save()
    clearTimeout(timer)
    timer = window.setTimeout(() => {
        const threads = Math.max(1, Math.round(Number(els.threads.value)) || defaultThreads())
        els.status.textContent = `Calculating… (limit ${settings.timeLimit} s)`
        els.status.className = ''
        pool.run(settings, threads)
    }, 150)
}

const summary = (r: WorkerResponse) => {
    const s = r.stats!
    return `${s.width} × ${s.height} tiles · ${s.entities} entities · ${name(r.belt ?? '')} · ${r.ms.toFixed(0)} ms`
}

function renderResult(r: WorkerResponse) {
    const has = !!r.bp
    els.copy.disabled = els.fbe.disabled = els.download.disabled = !has
    if (!r.ok) {
        els.status.textContent = `Failed: ${r.error}`
        els.status.className = 'err'
    } else {
        els.status.textContent = summary(r)
        els.status.className = r.validation.length ? 'err' : ''
    }
    const marks = [
        ...r.inputs.map((i) => ({ x: i.x, y: i.y, dir: i.dir, label: i.item, color: '#3fae5a' })),
        ...r.outputs.map((o) => ({ x: o.x, y: o.y, dir: o.dir, label: o.item, color: '#f0a63a' })),
    ]
    preview.set(r.ents, r.wires, r.origin, marks, r.frame && { ...r.frame, side: settings.inputSide })
    renderDetails(r)
}

/** Module and beacon choices of one recipe; machines without slots take neither. */
function moduleCells(recipe: string, machine: string) {
    const m = GAME.machines[machine]
    if (!m.modules) return '<span class="muted">no slots</span>'
    const setup = setupOf(recipe, settings)
    const allowed = Object.values(GAME.modules).filter((x) => moduleAllowed(x.id, GAME.recipes[recipe], m, GAME))
    const current = allowed.some((x) => x.id === setup.module) ? setup.module : ''
    const rows = ['no beacons', '1 row', '2 rows'].map((t, i) => option(i, t, i === setup.beacons)).join('')
    const beacon = setup.beacons ? `<select data-setup="beaconModule" data-for="${recipe}">${moduleOptions(beaconModules(GAME), setup.beaconModule)}</select>` : ''
    return `<select data-setup="module" data-for="${recipe}">${option('', 'no module')}${moduleOptions(allowed, current)}</select><select data-setup="beacons" data-for="${recipe}">${rows}</select>${beacon}`
}

function renderDetails(r: WorkerResponse) {
    renderRaw()
    syncArrangement()
    els.machineReset.hidden = Object.keys(settings.machineFor).length === 0
    els.recipeReset.hidden = Object.keys(settings.recipeFor).length === 0
    els.moduleReset.hidden = Object.keys(settings.moduleFor).length === 0
    const rows = r.machines.map((m) => {
        const built = r.built.filter((b) => b.recipe === m.recipe).reduce((a, b) => a + b.count, 0)
        const producers = GAME.recipes[m.recipe].producers
        const select =
            producers.length > 1
                ? `<select data-recipe="${m.recipe}">${producers
                      .map((p) => `<option value="${p}" ${p === m.machine ? 'selected' : ''}>${name(p)}</option>`)
                      .join('')}</select>`
                : name(m.machine)
        const out = GAME.recipes[m.recipe].out[0].id
        const choices = recipesFor(out, GAME)
        const recipe =
            choices.length > 1
                ? `<select data-item="${out}" title="Recipe used to make ${name(out)}">${choices.map((c) => option(c.id, c.name, c.id === m.recipe)).join('')}</select>`
                : name(m.recipe)
        const rawBtn = out !== settings.target ? `<button class="link" data-makeraw="${out}" title="Supply this item by belt instead of crafting it">raw</button>` : ''
        return `<tr><td>${icon(m.recipe)}${recipe}</td><td>${select}</td><td>${moduleCells(m.recipe, m.machine)}</td><td class="num">${m.exact.toFixed(2)}</td><td class="num">${built}</td><td>${rawBtn}</td></tr>`
    })
    els.machines.innerHTML = `<tr><th><span class="help" title="Recipe in the production chain; items with several recipes let you choose">Recipe</span></th><th><span class="help" title="Machine that crafts the recipe; pick another one in the list">Machine</span></th><th><span class="help" title="Module in every slot, rows of beacons and their module, for this recipe only">Modules · beacons</span></th><th><span class="help" title="Exact number of machines the rate requires, at full speed">Needed</span></th><th><span class="help" title="Machines placed in the blueprint, rounded up per block">Built</span></th><th></th></tr>${rows.join('')}`

    const raw = r.raw.map((x) => {
        const mine = r.inputs.filter((i) => i.item === x.item)
        const entries = mine.length
        const unit = GAME.items[x.item]?.fluid ? 'u/s' : '/s'
        // The placeholder shows where the generator put the input when it is not pinned.
        const tile = settings.pinsOn
            ? `<td><input class="pin" data-pin="${x.item}" value="${(settings.pins[x.item] ?? []).join(',')}" placeholder="${mine.map((i) => i.tile).join(',')}" /></td>`
            : ''
        return `<tr><td>${icon(x.item)}${name(x.item)}</td><td class="num">${x.rate.toFixed(2)} ${unit}</td><td class="num">${entries} entr${entries > 1 ? 'ies' : 'y'}</td>${tile}</tr>`
    })
    const tileHead = settings.pinsOn
        ? '<th><span class="help" title="Tile of the input edge where this input enters, from 1. One tile per belt, e.g. 2,3. Empty: the generator chooses (shown in grey).">Tile</span></th>'
        : ''
    els.inputs.innerHTML = `<tr><th><span class="help" title="Raw input brought in from outside">Item</span></th><th><span class="help" title="Amount the blueprint consumes">Rate</span></th><th><span class="help" title="Belts or pipes this input enters the blueprint through">Entries</span></th>${tileHead}</tr>${raw.join('')}`

    const msgs = [
        ...(r.error ? [`<li class="err">${r.error}</li>`] : []),
        ...r.validation.map((v) => `<li class="err">${v}</li>`),
        ...r.warnings.map((w) => `<li class="warn">${w}</li>`),
    ]
    if (r.ok && !r.validation.length) msgs.unshift('<li>Validation: no mixed items or fluids, every machine is supplied, emptied and powered.</li>')
    const sides: Record<string, string> = { N: 'top', E: 'right', S: 'bottom', W: 'left' }
    const opposite: Record<string, string> = { N: 'S', E: 'W', S: 'N', W: 'E' }
    if (r.ok && settings.arrangement === 'custom' && r.stats) {
        const { axis, size } = settings.custom
        const free = axis === 'width' ? `resulting height ${r.stats.height}` : `resulting width ${r.stats.width}`
        msgs.push(`<li>Custom layout: max ${axis} ${size}, ${free} (${r.columns ?? 1} column${(r.columns ?? 1) > 1 ? 's' : ''}).</li>`)
    }
    if (r.ok && settings.arrangement === 'row' && (r.columns ?? 1) > 1) msgs.push(`<li>Row layout: ${r.columns} blocks side by side.</li>`)
    if (r.ok && settings.arrangement === 'grid' && !r.warnings.some((w) => w.startsWith('2D')))
        msgs.push(
            r.columns && r.columns > 1
                ? `<li>2D layout: ${r.columns} columns of blocks.</li>`
                : '<li>2D layout: a single column is already the most square shape.</li>',
        )
    if (r.ok && r.split.length) msgs.push(`<li>Split over several blocks, because one belt could not carry it all: ${r.split.map((x) => `${name(x.recipe)} (${x.blocks})`).join(', ')}.</li>`)
    if (r.ok && r.copies > 1)
        msgs.push(`<li>Parallel: ${r.copies} copies of the chain at ${+(settings.rate / r.copies).toFixed(3)}/s each, because one belt could not carry the whole flow. Each copy has its own inputs, ${r.copyStep} tiles further along the input edge.</li>`)
    if (r.outputs.length) msgs.push(`<li>Inputs on the ${sides[settings.inputSide]} (green), ${name(r.outputs[0].item)} leaves on the ${sides[opposite[settings.inputSide]]} (orange).</li>`)
    els.messages.innerHTML = msgs.join('')
}

// ---------- events ----------
// The unit is not in this list: it changes how the rate is shown, not the rate.
for (const el of [
    els.rate, els.belt, els.near, els.research, els.bulk, els.pole, els.di, els.pinsOn, els.saturated, els.reorder, els.assembler, els.timeLimit,
    els.module, els.beacons, els.beaconModule, els.machineQuality, els.moduleQuality,
])
    el.addEventListener('change', run)
els.target.addEventListener('click', () =>
    openPicker({
        title: 'Select product',
        items: producible,
        selected: settings.target,
        onPick: (id) => {
            settings.target = id
            syncTarget()
            run()
        },
    }),
)
els.side.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-side]')
    if (!b) return
    settings.inputSide = b.dataset.side as Side
    syncSide()
    run()
})
els.arrangement.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-arrangement]')
    if (!b) return
    settings.arrangement = b.dataset.arrangement as Arrangement
    syncArrangement()
    run()
})
for (const [axis, input, other] of [
    ['width', els.customW, els.customH],
    ['height', els.customH, els.customW],
] as const) {
    // Only one side can be fixed: typing in one field empties the other.
    input.addEventListener('input', () => {
        if (input.value) other.value = ''
    })
    input.addEventListener('change', () => {
        const size = Math.round(Number(input.value))
        if (size >= 1) {
            settings.custom = { axis, size }
            run()
        } else syncArrangement()
    })
}
els.machineReset.addEventListener('click', () => {
    settings.machineFor = {}
    run()
})
els.recipeReset.addEventListener('click', () => {
    settings.recipeFor = {}
    run()
})
els.moduleReset.addEventListener('click', () => {
    settings.moduleFor = {}
    run()
})
els.threads.addEventListener('change', () => {
    const n = Math.round(Number(els.threads.value))
    if (n >= 1) localStorage.setItem(THREADS_STORE, String(Math.min(8, n)))
    else localStorage.removeItem(THREADS_STORE)
    els.threads.value = localStorage.getItem(THREADS_STORE) ?? String(defaultThreads())
    run()
})
els.unit.addEventListener('change', () => {
    // The stored rate is per second; only the display changes.
    els.rate.value = String(+(settings.rate * Number(els.unit.value)).toFixed(4))
})

els.inputs.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement
    if (!t.dataset.pin) return
    const tiles = t.value
        .split(/[\s,;]+/)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 1)
    const pins = { ...settings.pins }
    if (tiles.length) pins[t.dataset.pin] = tiles
    else delete pins[t.dataset.pin]
    settings.pins = pins
    run()
})

document.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement
    if (t.dataset.raw) {
        settings.raw = settings.raw.filter((r) => r !== t.dataset.raw)
        run()
    } else if (t.dataset.makeraw) {
        if (!settings.raw.includes(t.dataset.makeraw)) settings.raw = [...settings.raw, t.dataset.makeraw]
        run()
    }
})
document.addEventListener('change', (ev) => {
    const t = ev.target as HTMLSelectElement
    if (t.dataset.recipe) {
        settings.machineFor = { ...settings.machineFor, [t.dataset.recipe]: t.value }
        run()
    } else if (t.dataset.item) {
        settings.recipeFor = { ...settings.recipeFor, [t.dataset.item]: t.value }
        run()
    } else if (t.dataset.setup && t.dataset.for) {
        const id = t.dataset.for
        const value = t.dataset.setup === 'beacons' ? Number(t.value) : t.value
        settings.moduleFor = { ...settings.moduleFor, [id]: { ...setupOf(id, settings), [t.dataset.setup]: value } }
        run()
    }
})
$('rawAddBtn').addEventListener('click', () =>
    openPicker({
        title: 'Item supplied by belt or pipe',
        items: Object.values(GAME.items).filter((i) => !settings.raw.includes(i.id)),
        onPick: (id) => {
            if (!settings.raw.includes(id)) settings.raw = [...settings.raw, id]
            run()
        },
    }),
)
$('rawReset').addEventListener('click', () => {
    settings.raw = [...DEFAULT_RAW]
    run()
})
$('fit').addEventListener('click', () => preview.fit())
els.copy.addEventListener('click', async () => {
    if (!last?.bp) return
    const ok = await copyText(last.bp)
    els.copy.textContent = ok ? 'Copied!' : 'Copy failed'
    setTimeout(() => (els.copy.textContent = 'Copy'), 1200)
})

// The async clipboard API only exists in secure contexts; opening the dev server through
// the WSL or LAN address is plain http, so fall back to the legacy selection copy.
async function copyText(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text)
            return true
        }
    } catch {
        // Permission refused: the legacy path below may still work.
    }
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try {
        ok = document.execCommand('copy')
    } catch {
        ok = false
    }
    ta.remove()
    return ok
}
els.fbe.addEventListener('click', () => {
    // Fragment, not query: the blueprint never leaves the browser.
    if (last?.bp) window.open(`${FBE_URL}#source=${encodeURIComponent(last.bp)}`, '_blank', 'noopener')
})
els.download.addEventListener('click', () => {
    if (!last?.bp) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([last.bp], { type: 'text/plain' }))
    a.download = `${settings.target}-${settings.rate}.txt`
    a.click()
    URL.revokeObjectURL(a.href)
})

syncForm()
run()
