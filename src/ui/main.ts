import { GAME, gameFor, useGame } from '../data/game.ts'
import { encode } from '../engine/blueprint.ts'
import { beaconModules, moduleAllowed, setupOf } from '../engine/effects.ts'
import {
    type Arrangement,
    DEFAULT_RAW,
    type ModuleSetup,
    type Product,
    type Saturated,
    type Settings,
    type Side,
    TIME_LIMIT_MAX,
    TIME_LIMIT_MIN,
    defaultSettings,
    productsOf,
    recipesFor,
} from '../engine/settings.ts'
import { History } from './history.ts'
import { iconHtml, onAtlas } from './icons.ts'
import { openPicker } from './picker.ts'
import { Preview } from './preview.ts'
import { type PoolUpdate, SearchPool, defaultThreads } from './pool.ts'
import type { WorkerResponse } from './worker.ts'

const FBE_URL = 'https://fbe.factorygamefan.com/'
const STORE = 'flg-settings-v1'
const THREADS_STORE = 'flg-threads'
const MORE_STORE = 'flg-more-time'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

const els = {
    spaceAge: $<HTMLInputElement>('spaceAge'),
    version: $('version'),
    qualityBox: $('qualityBox'),
    products: $('products'),
    productAdd: $<HTMLButtonElement>('productAdd'),
    unit: $<HTMLSelectElement>('unit'),
    belt: $<HTMLSelectElement>('belt'),
    near: $<HTMLSelectElement>('near'),
    research: $<HTMLSelectElement>('research'),
    bulk: $<HTMLInputElement>('bulk'),
    pole: $<HTMLSelectElement>('pole'),
    di: $<HTMLInputElement>('di'),
    pinsOn: $<HTMLInputElement>('pinsOn'),
    outsOn: $<HTMLInputElement>('outsOn'),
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
    sizeOnly: $<HTMLInputElement>('sizeOnly'),
    pinsHint: $('pinsHint'),
    outsHint: $('outsHint'),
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
    progress: $('progress'),
    stop: $<HTMLButtonElement>('stop'),
    more: $('more'),
    resume: $<HTMLButtonElement>('resume'),
    moreTime: $<HTMLSelectElement>('moreTime'),
    copy: $<HTMLButtonElement>('copy'),
    fbe: $<HTMLButtonElement>('fbe'),
    download: $<HTMLButtonElement>('download'),
    machines: $<HTMLTableElement>('machines'),
    inputs: $<HTMLTableElement>('inputs'),
    outputs: $<HTMLTableElement>('outputs'),
    messages: $<HTMLUListElement>('messages'),
}

// ---------- item lists ----------
// An item chosen before the expansion was switched on or off may only exist in the other game.
const name = (id: string) => GAME.items[id]?.name ?? GAME.recipes[id]?.name ?? gameFor(!settings.spaceAge).items[id]?.name ?? id
const producible = () => Object.values(GAME.items).filter((i) => recipesFor(i.id, GAME).length > 0)
const icon = (id: string) => iconHtml(id, 20)
const option = (value: string | number, text: string, selected = false) => `<option value="${value}" ${selected ? 'selected' : ''}>${text}</option>`
const moduleOptions = (list: { id: string; name: string }[], selected?: string) => list.map((m) => option(m.id, m.name, m.id === selected)).join('')
els.module.innerHTML = option('', 'None') + moduleOptions(Object.values(GAME.modules))
els.beaconModule.innerHTML = moduleOptions(beaconModules(GAME))
els.machineQuality.innerHTML = els.moduleQuality.innerHTML = GAME.qualities.map((q, i) => option(i, q.name)).join('')
onAtlas(() => {
    syncProducts()
    if (last) renderDetails(last)
})

// ---------- settings state ----------
let settings: Settings = load()
useGame(settings.spaceAge)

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

function setProducts([first, ...extras]: Product[]) {
    settings.target = first.item
    settings.rate = first.rate
    settings.extras = extras
}

function syncProducts() {
    const list = productsOf(settings)
    const unit = Number(els.unit.value)
    els.products.innerHTML = list
        .map(
            (p, i) =>
                `<div class="product"><button type="button" class="item-btn" data-product="${i}" title="Change this product">${iconHtml(p.item, 32)}<span>${name(p.item)}</span></button>` +
                `<input type="number" min="0.01" step="any" data-rate="${i}" value="${+(p.rate * unit).toFixed(4)}" aria-label="Rate of ${name(p.item)}" />` +
                (list.length > 1 ? `<button type="button" data-drop="${i}" title="Remove this product">×</button>` : '') +
                '</div>',
        )
        .join('')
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
    syncFreeSide()
}

function syncFreeSide() {
    const { axis } = settings.custom
    // The free side shows what the last layout came to.
    const st = last?.ok ? last.stats : undefined
    els.customW.placeholder = axis === 'height' && st ? `≈ ${st.width}` : 'auto'
    els.customH.placeholder = axis === 'width' && st ? `≈ ${st.height}` : 'auto'
}

/** What the form offers in a game with or without the expansion. */
function syncGame() {
    els.spaceAge.checked = settings.spaceAge
    els.version.textContent = GAME.version.split('.').slice(0, 2).join('.')
    for (const o of els.belt.options) o.hidden = o.disabled = Number(o.value) >= GAME.belts.length
    if (settings.belt !== 'auto') settings.belt = Math.min(settings.belt, GAME.belts.length - 1)
    // The qualities chosen are kept for when the expansion comes back; the engine ignores them.
    els.qualityBox.hidden = GAME.qualities.length < 2
}

function syncForm() {
    syncGame()
    syncProducts()
    syncSide()
    syncArrangement()
    els.assembler.value = settings.assembler
    els.belt.value = String(settings.belt)
    els.near.value = settings.nearInserter
    els.research.value = String(settings.inserterResearch)
    els.bulk.checked = settings.allowBulk
    els.pole.value = settings.pole
    els.di.checked = settings.directInsertion
    els.pinsOn.checked = settings.pinsOn
    els.outsOn.checked = settings.outsOn
    els.saturated.value = settings.saturated
    els.module.value = settings.moduleDefault.module
    els.beacons.value = String(settings.moduleDefault.beacons)
    els.beaconModule.value = settings.moduleDefault.beaconModule
    els.machineQuality.value = String(settings.machineQuality)
    els.moduleQuality.value = String(settings.moduleQuality)
    els.threads.value = localStorage.getItem(THREADS_STORE) ?? String(defaultThreads())
    els.reorder.checked = settings.reorder
    els.sizeOnly.checked = settings.sizeOnly
    els.pinsHint.hidden = !settings.pinsOn
    els.outsHint.hidden = !settings.outsOn
    els.timeLimit.value = String(settings.timeLimit)
    renderRaw()
}

function readForm() {
    settings.belt = els.belt.value === 'auto' ? 'auto' : Number(els.belt.value)
    settings.nearInserter = els.near.value
    settings.inserterResearch = Number(els.research.value)
    settings.allowBulk = els.bulk.checked
    settings.pole = els.pole.value
    settings.directInsertion = els.di.checked
    settings.pinsOn = els.pinsOn.checked
    settings.outsOn = els.outsOn.checked
    settings.saturated = els.saturated.value as Saturated
    settings.moduleDefault = {
        module: els.module.value,
        beacons: Number(els.beacons.value) as ModuleSetup['beacons'],
        beaconModule: els.beaconModule.value,
    }
    settings.machineQuality = Number(els.machineQuality.value)
    settings.moduleQuality = Number(els.moduleQuality.value)
    settings.reorder = els.reorder.checked
    settings.sizeOnly = els.sizeOnly.checked
    els.pinsHint.hidden = !settings.pinsOn
    els.outsHint.hidden = !settings.outsOn
    settings.assembler = els.assembler.value
    const t = Math.round(Number(els.timeLimit.value))
    if (t >= TIME_LIMIT_MIN) settings.timeLimit = Math.min(TIME_LIMIT_MAX, t)
    els.timeLimit.value = String(settings.timeLimit)
}

function renderRaw(gently = false) {
    const chips = settings.raw.filter((id) => GAME.items[id]).map((id) => `<span class="chip">${icon(id)}${name(id)}<button data-raw="${id}" title="Remove">×</button></span>`)
    setHtml(els.raw, chips.join(''), gently)
}

const shown = new Map<HTMLElement, string>()
const waiting = new Map<HTMLElement, string>()
/**
 * Replaces what an element holds. Results come in every second or so while someone may be using a
 * list in it: with `gently` it does so only for something new, and waits for the focus to leave.
 */
function setHtml(el: HTMLElement, html: string, gently = false) {
    waiting.delete(el)
    if (gently && shown.get(el) === html) return
    if (gently && el.contains(document.activeElement)) {
        waiting.set(el, html)
        return
    }
    shown.set(el, html)
    el.innerHTML = html
}

// ---------- search ----------
let last: WorkerResponse | undefined
const preview = new Preview($<HTMLCanvasElement>('canvas'), $('tooltip'))
const pool = new SearchPool(onSearch)
const history = new History($<HTMLButtonElement>('historyBtn'), $('history'), () => pool.elapsed)

/** Fills the bar over the time limit; a search that needs longer leaves it full and pulsing. */
function startProgress(seconds: number) {
    stopProgress()
    const fill = els.progress.animate({ transform: ['scaleX(0)', 'scaleX(1)'] }, { duration: seconds * 1000, fill: 'forwards' })
    fill.onfinish = () => els.progress.classList.add('over')
}

function stopProgress() {
    els.progress.classList.remove('over')
    for (const a of els.progress.getAnimations()) a.cancel()
}

/** Runs the bar to its end from wherever it is, then fades it out. */
function endProgress() {
    const from = getComputedStyle(els.progress).transform
    stopProgress()
    els.progress.animate(
        [{ transform: from }, { transform: 'scaleX(1)', opacity: 1, offset: 0.4 }, { transform: 'scaleX(1)', opacity: 0 }],
        { duration: 400 },
    )
}

/** The result on screen comes from the search that is running, not from earlier settings. */
let fresh = false
/** Result a resumed search started from, to say whether it found better. */
let resumedFrom: WorkerResponse | undefined

function onSearch({ best, score, finished, total, stopped }: PoolUpdate) {
    const done = finished >= total
    if (done) endProgress()
    // A later result only replaces the drawing when it is better.
    if (best && last !== best) {
        const better = fresh
        fresh = true
        last = best
        renderResult(best, better)
        if (best.stats) history.add({ t: best.ms, width: best.stats.width, height: best.stats.height, entities: best.stats.entities, score })
    }
    syncSearch(!done, best)
    if (best?.ok) els.status.textContent = `${summary(best)} · ${progressNote(best, finished, total, stopped)}`
    else if (stopped) renderNothing(STOPPED)
}

function progressNote(best: WorkerResponse, finished: number, total: number, stopped: boolean) {
    if (finished < total) return `still improving (${finished}/${total} searches done)`
    if (stopped) return 'stopped'
    if (resumedFrom === best) return 'nothing better found in the extra time'
    return total > 1 ? `best of ${total} searches` : 'done'
}

/** Shows Stop during a search, and after it what gives it more time, when that can help. */
function syncSearch(running: boolean, best?: WorkerResponse) {
    history.running = running
    els.stop.hidden = !running
    els.more.hidden = running || (!!best && !best.ok && !best.error?.includes('compute time'))
    els.resume.textContent = best?.ok ? 'Keep optimizing' : 'Search longer'
}

function startSearch(seconds: number, resume: boolean) {
    const missing = productsOf(settings).filter((p) => !recipesFor(p.item, GAME).length)
    if (missing.length) {
        const where = settings.spaceAge ? 'only made in the game without Space Age' : 'only made with the Space Age DLC'
        endProgress()
        renderNothing(`${missing.map((p) => name(p.item)).join(', ')}: ${where}`)
        els.status.className = 'err'
        syncSearch(false)
        els.more.hidden = true
        return
    }
    const threads = Math.max(1, Math.round(Number(els.threads.value)) || defaultThreads())
    resumedFrom = resume ? last : undefined
    fresh = resume
    els.status.className = ''
    els.status.textContent = resume && last ? `${summary(last)} · looking for better (${seconds} s)` : `Calculating… (limit ${seconds} s)`
    startProgress(seconds)
    if (resume) pool.resume(seconds, threads)
    else {
        pool.run({ ...settings, timeLimit: seconds }, threads)
        history.clear()
    }
    syncSearch(true)
}

const STOPPED = 'Stopped before a first layout was found'

let timer: number | undefined
function run() {
    readForm()
    save()
    // What is still running answers settings that have just changed.
    pool.cancel()
    clearTimeout(timer)
    timer = window.setTimeout(() => startSearch(settings.timeLimit, false), 150)
}

const summary = (r: WorkerResponse) => {
    const s = r.stats!
    return `${s.width} × ${s.height} tiles · ${s.entities} entities · ${name(r.belt ?? '')} · ${(r.ms / 1000).toFixed(1)} s`
}

/** Blueprint string of the result on screen, which Copy, Download and FBE use. */
let code = ''
function setCode(text: string) {
    code = text
    els.copy.disabled = els.fbe.disabled = els.download.disabled = !text
}

/** No layout for these settings: the one on screen was made with others. */
function renderNothing(why: string) {
    last = undefined
    history.clear()
    setCode('')
    preview.set([], [], { x: 0, y: 0 }, [])
    els.messages.innerHTML = ''
    els.status.textContent = why
}

/** `better`: improves on a result of the same search, so what the user is doing goes first. */
function renderResult(r: WorkerResponse, better: boolean) {
    // Until the new string is ready, the one of a slightly worse layout still does.
    if (!better) setCode('')
    if (r.blueprint)
        void encode(r.blueprint).then((text) => {
            if (last === r) setCode(text)
        })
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
    preview.set(r.ents, r.wires, r.origin, marks, r.frame && { ...r.frame, side: settings.inputSide, ins: settings.pinsOn, outs: settings.outsOn }, better)
    renderDetails(r, better)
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

/** Tiles asked for; the placeholder shows what the generator chose where there are none. */
const tileCell = (kind: 'pin' | 'out', item: string, tiles: Record<string, number[]>, now: { tile: number }[]) =>
    `<td><input class="pin" data-${kind}="${item}" aria-label="Tile of ${name(item)}" value="${(tiles[item] ?? []).join(',')}" placeholder="${now.map((i) => i.tile).join(',')}" /></td>`

function renderDetails(r: WorkerResponse, better = false) {
    renderRaw(better)
    if (better) syncFreeSide()
    else syncArrangement()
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
        const rawBtn = !productsOf(settings).some((p) => p.item === out) ? `<button class="link" data-makeraw="${out}" title="Supply this item by belt instead of crafting it">raw</button>` : ''
        return `<tr><td>${icon(m.recipe)}${recipe}</td><td>${select}</td><td>${moduleCells(m.recipe, m.machine)}</td><td class="num">${m.exact.toFixed(2)}</td><td class="num">${built}</td><td>${rawBtn}</td></tr>`
    })
    setHtml(els.machines, `<tr><th><span class="help" title="Recipe in the production chain; items with several recipes let you choose">Recipe</span></th><th><span class="help" title="Machine that crafts the recipe; pick another one in the list">Machine</span></th><th><span class="help" title="Module in every slot, rows of beacons and their module, for this recipe only">Modules · beacons</span></th><th><span class="help" title="Exact number of machines the rate requires, at full speed">Needed</span></th><th><span class="help" title="Machines placed in the blueprint, rounded up per block">Built</span></th><th></th></tr>${rows.join('')}`, better)

    const raw = r.raw.map((x) => {
        const mine = r.inputs.filter((i) => i.item === x.item)
        const entries = mine.length
        const unit = GAME.items[x.item]?.fluid ? 'u/s' : '/s'
        const tile = settings.pinsOn ? tileCell('pin', x.item, settings.pins, mine) : ''
        return `<tr><td>${icon(x.item)}${name(x.item)}</td><td class="num">${x.rate.toFixed(2)} ${unit}</td><td class="num">${entries} entr${entries > 1 ? 'ies' : 'y'}</td>${tile}</tr>`
    })
    const tileHead = settings.pinsOn
        ? '<th><span class="help" title="Tile of the input edge where this input enters, from 1. One tile per belt, e.g. 2,3. Empty: the generator chooses (shown in grey).">Tile</span></th>'
        : ''
    setHtml(els.inputs, `<tr><th><span class="help" title="Raw input brought in from outside">Item</span></th><th><span class="help" title="Amount the blueprint consumes">Rate</span></th><th><span class="help" title="Belts or pipes this input enters the blueprint through">Entries</span></th>${tileHead}</tr>${raw.join('')}`, better)

    const products = productsOf(settings).map((p) => {
        const mine = r.outputs.filter((o) => o.item === p.item)
        const [unit, line] = GAME.items[p.item]?.fluid ? ['u/s', 'pipe'] : ['/s', 'belt']
        const lines = mine.length ? `${mine.length} ${line}${mine.length > 1 ? 's' : ''}` : ''
        return `<tr><td>${icon(p.item)}${name(p.item)}</td><td class="num">${p.rate.toFixed(2)} ${unit}</td><td class="num">${lines}</td>${settings.outsOn ? tileCell('out', p.item, settings.outs, mine) : ''}</tr>`
    })
    const outHead = settings.outsOn
        ? '<th><span class="help" title="Tile of the output edge where this product leaves, from 1. Its belts are joined into as many as there are tiles, e.g. 2,3 for two. Empty: the generator chooses (shown in grey).">Tile</span></th>'
        : ''
    setHtml(els.outputs, `<tr><th><span class="help" title="Item the blueprint delivers">Item</span></th><th><span class="help" title="Amount the blueprint delivers">Rate</span></th><th><span class="help" title="Belts or pipes this product leaves the blueprint on">Exits</span></th>${outHead}</tr>${products.join('')}`, better)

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
        msgs.push(`<li>Parallel: ${r.copies} copies of the chain, each at 1/${r.copies} of the rate, because one belt could not carry the whole flow. Each copy has its own inputs, ${r.copyStep} tiles further along the input edge.</li>`)
    const leaving = [...new Set(r.outputs.map((o) => name(o.item)))]
    if (leaving.length) msgs.push(`<li>Inputs on the ${sides[settings.inputSide]} (green), ${leaving.join(', ')} ${leaving.length > 1 ? 'leave' : 'leaves'} on the ${sides[opposite[settings.inputSide]]} (orange).</li>`)
    els.messages.innerHTML = msgs.join('')
}

// ---------- events ----------
// The unit is not in this list: it changes how the rates are shown, not the rates.
for (const el of [
    els.belt, els.near, els.research, els.bulk, els.pole, els.di, els.pinsOn, els.outsOn, els.saturated, els.reorder, els.sizeOnly, els.assembler, els.timeLimit,
    els.module, els.beacons, els.beaconModule, els.machineQuality, els.moduleQuality,
])
    el.addEventListener('change', run)
/** Picks an item that is not a product yet, for line `i` of the list or for a new one. */
function pickProduct(i: number) {
    const list = productsOf(settings)
    openPicker({
        title: i < list.length ? 'Select product' : 'Add product',
        items: producible().filter((x) => x.id === list[i]?.item || !list.some((p) => p.item === x.id)),
        selected: list[i]?.item,
        onPick: (item) => {
            list[i] = { item, rate: (list[i] ?? list[list.length - 1]).rate }
            setProducts(list)
            syncProducts()
            run()
        },
    })
}
els.productAdd.addEventListener('click', () => pickProduct(productsOf(settings).length))
els.products.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-product],[data-drop]')
    if (b?.dataset.product) pickProduct(Number(b.dataset.product))
    else if (b?.dataset.drop) {
        const drop = Number(b.dataset.drop)
        setProducts(productsOf(settings).filter((_, i) => i !== drop))
        syncProducts()
        run()
    }
})
els.products.addEventListener('change', (ev) => {
    const t = ev.target as HTMLInputElement
    const rate = Number(t.value) / Number(els.unit.value)
    if (rate > 0) {
        setProducts(productsOf(settings).map((p, i) => (i === Number(t.dataset.rate) ? { ...p, rate } : p)))
        run()
    } else syncProducts()
})
els.spaceAge.addEventListener('change', () => {
    settings.spaceAge = els.spaceAge.checked
    useGame(settings.spaceAge)
    // The result on screen names recipes and machines this game may not have.
    renderNothing('Calculating…')
    setHtml(els.machines, '')
    setHtml(els.inputs, '')
    setHtml(els.outputs, '')
    syncForm()
    run()
})
for (const el of [els.machines, els.inputs, els.outputs, els.raw])
    el.addEventListener('focusout', () =>
        // The focus may only be moving to another field of the same table.
        setTimeout(() => {
            const html = waiting.get(el)
            if (html !== undefined) setHtml(el, html, true)
        }),
    )
els.stop.addEventListener('click', () => {
    clearTimeout(timer)
    if (pool.running) pool.stop()
    else {
        // Pressed between a change of settings and the start of its search.
        endProgress()
        syncSearch(false)
        renderNothing(STOPPED)
    }
})
els.resume.addEventListener('click', () => startSearch(Number(els.moreTime.value), pool.resumable))
els.moreTime.addEventListener('change', () => localStorage.setItem(MORE_STORE, els.moreTime.value))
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
// The stored rates are per second; only the display changes.
els.unit.addEventListener('change', syncProducts)

for (const table of [els.inputs, els.outputs])
    table.addEventListener('change', (ev) => {
        const t = ev.target as HTMLInputElement
        const key = t.dataset.pin ? 'pins' : 'outs'
        const item = t.dataset.pin ?? t.dataset.out
        if (!item) return
        const tiles = t.value
            .split(/[\s,;]+/)
            .map(Number)
            .filter((n) => Number.isInteger(n) && n >= 1)
        const next = { ...settings[key] }
        if (tiles.length) next[item] = tiles
        else delete next[item]
        settings[key] = next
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
    if (!code) return
    const ok = await copyText(code)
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
    if (code) window.open(`${FBE_URL}#source=${encodeURIComponent(code)}`, '_blank', 'noopener')
})
els.download.addEventListener('click', () => {
    if (!code) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([code], { type: 'text/plain' }))
    a.download = `${productsOf(settings).map((p) => `${p.item}-${+p.rate.toFixed(4)}`).join('_')}.txt`
    a.click()
    URL.revokeObjectURL(a.href)
})

els.moreTime.value = localStorage.getItem(MORE_STORE) ?? els.moreTime.value
if (!els.moreTime.value) els.moreTime.value = '60'
syncForm()
run()
