# Factorio Layout Generator

Pick an item and a rate; get a compact, ratio-correct, powered Factorio 2.0 / Space Age
blueprint for the whole production chain, starting from plates and the four oil-product
fluids (water, heavy oil, light oil, petroleum gas).

- **Ratios**: exact rational solve of the recipe tree, then a whole number of machines per
  step. Belt lanes and inserter throughput are checked against the real rates. When a
  machine's sides cannot hold enough inserters, more machines share the work.
- **Modules, beacons, quality**: a default module, beacon rows and building/module quality,
  and per-recipe choices in the Machines table. Productivity (built-in bonuses of the
  electromagnetic plant, foundry and biochamber included) lowers what is needed upstream;
  beacon strength is worked out machine by machine from the beacons that really reach it.
- **Recipe choice**: items with several recipes (casting, bioplastic...) get a list in the
  Machines table.
- **Compactness**: machines sit in rows with belts and pipes along their long sides, and a
  producer that feeds a single consumer is merged into the consumer's block by **direct
  insertion** (e.g. copper cable straight into green circuits).
- **Routing**: belts (with undergrounds and splitters) and pipes (with pipe-to-ground and a
  strict no-mixing rule) are routed by A* in a channel west of each column of blocks. A net
  with no way left moves only the belts and pipes that block it, and those are routed again.
- **Layout**: *Column* stacks every block in one column; *Row* puts every block side by
  side in one row, top-aligned, belts running along the row above and below them; *Custom*
  takes a maximum width or height in tiles (of the finished, rotated blueprint) and uses as
  many columns as the width allows, or as few as the height allows, so the other side comes
  out as short as possible; *2D* (default) splits the producer-first block order into
  several columns, each with its own channel, and keeps the most square result among a few column counts (one column
  included, which wins when the blocks are already wider than tall). Belts that change
  column go round the blocks through the gaps and margins; channels, gaps and margins widen
  together until everything routes, and the single column is the fallback.
- **Max compute time** (5 s by default, 1-120 s): 2D routes more column counts while time
  is left, then Row, 2D and Custom spend the rest tightening the result, narrowing one
  channel, the block gaps or the margins by a tile and keeping each change that still
  routes and validates. The limit covers the whole search, every belt tier and copy count
  included; only when no layout has been found yet does it go on, for at most 12 s more
  (3 s more for a 1 s limit). Since the search stops on the clock, a busy machine can
  return a slightly looser layout for the same settings; `Settings.workLimit` counts router
  steps instead and always gives the same result.
- **Rearrange blocks with the time left** (on by default): once tightening stops, Row, 2D
  and Custom try other arrangements: two blocks swapped, or a block moved to the next
  column, keeping each one that routes, validates and is smaller, then tighten again.
  Arrangements that cannot win even before routing are skipped.
- **Searches** (one per processor core but one, 8 at most): the web UI runs several searches
  at once in web workers. The first is the plain one; the others start from another block
  order and keep jumping to random arrangements until the time limit. The best result is
  shown as soon as it is known. On six recipes at the default 5 s, the best of 8 was 5 to
  27 % smaller than the plain search.
- **When a belt is too slow**: an inserter drops items on one lane only, so a machine row's
  output is capped at half a belt (30/s on turbo belt), and a raw input at one full belt.
  When even the chosen or fastest belt cannot carry a flow, there are two ways out:
  - *Split*: only the overloaded recipes get several blocks. Each producing block feeds its
    own consumers and is sized for them, so no belt carries more than it can.
  - *Copy*: the whole chain is built several times at a fraction of the rate, stacked along
    the input edge, each copy with its own input belts. Poles are placed in one copy and
    copied, then joined into one network, with extra poles where a gap is too wide.

  *Auto* (the default) gives each half of the time and keeps the smaller blueprint: copying
  tends to win when most of the chain is overloaded, splitting when one or two recipes are.
  A belt column on the output edge joins the products: on one lane, or on both when half of
  them come from each side. *Report an error* stops at "belt too slow".
- **Two items per belt**: when a machine needs more ingredients than its sides have belts,
  two items share one belt, one per lane. The router places the lane merge in the channel: a
  belt with nothing behind it, side-loaded from both sides (one item from each).
- **Power**: medium poles by default, greedy coverage plus a spanning tree of copper wires.
- **Validation**: every result is re-checked from the entities alone: which items can reach
  each belt tile, which fluids share a pipe network, whether every machine gets each of its
  ingredients and has its products taken away, and whether poles and wires reach everything
  in one network.

Raw inputs enter on one edge (green markers in the preview) and the product leaves on the
opposite one (orange marker). The **Input side** compass picks that edge; the layout is
built with inputs on the west and rotated as a whole.

**Fixed input tiles (main bus)**, off by default: once ticked, the Inputs table gets a Tile
column where each raw input gets the tile of the input edge it must enter at, counted from
1 from the left (inputs on top or bottom) or from the top (inputs on the left or right).
`2,3` asks for two belts. Empty leaves the choice to the generator, whose pick shows in
grey. Tiles count in the routing frame, which in Custom mode is exactly the max width or
height when it runs along the input edge. That frame becomes the blueprint's snapping grid,
so the cursor shows it in game and empty rows at the edge do not shift the inputs; the
preview draws it with its tile numbers. A pinned input enters only at its tile, and its
other machines branch off that belt. Pins of items the product does not take are ignored,
and switching the option off keeps them for later.

## Running

```sh
npm install
npm run dev        # web UI on http://localhost:5173
npm test           # vitest
npm run build      # static site in dist/
```

Command line, handy for quick checks:

```sh
node scripts/generate.ts processing-unit 0.5 --map
node scripts/generate.ts processing-unit 0.5 --column --map
node scripts/generate.ts processing-unit 0.5 --row --map
node scripts/generate.ts processing-unit 0.5 --width 60 --map
node scripts/generate.ts electromagnetic-science-pack 0.5 --time 30
node scripts/generate.ts advanced-circuit 1 --side S --width 40 --pin iron-plate=2 --pin copper-plate=3
node scripts/generate.ts processing-unit 2            # --split or --copies to force one way, --no-parallel to refuse
node scripts/generate.ts advanced-circuit 2 --module productivity-module-3 --beacons 1 --beacon-module speed-module-3 --quality rare
node scripts/generate.ts iron-gear-wheel 2 --recipe iron-gear-wheel=casting-iron-gear-wheel
node scripts/generate.ts processing-unit 0.5 --variant 3   # another search; --work 600000 for a repeatable one
node scripts/generate.ts electronic-circuit 5 --belt 1 --side S --assembler 2 --no-di
```

It prints the machine counts, validation result, an ASCII map (`--map`) and the blueprint
string. The UI's "Open in FBE" button opens the result in
[Factorio Blueprint Editor](https://fbe.factorygamefan.com) through the URL fragment, so the
blueprint never reaches a server.

## Game data

`src/data/game.json` and `public/icons.webp` are generated and committed. To rebuild them,
check out [factoriolab](https://github.com/factoriolab/factoriolab) and
[factorio-blueprint-editor](https://github.com/FactoryGameFan/factorio-blueprint-editor)
next to this repo and run:

```sh
npm run build-data   # or: node scripts/build-data.ts <factoriolabDir> <fbeDir>
```

factoriolab supplies the recipe list with Space Age producers, names and the icon atlas; the
FBE exporter dump supplies prototype geometry (sizes, fluid box connections, inserter reach,
pole ranges, underground lengths) and the in-game ingredient order, which decides which fluid
box each fluid uses.

## How it works

`src/engine/`, pure TypeScript with no DOM, so the same code runs in the web worker, the CLI
and the tests:

| stage | file | what it does |
| --- | --- | --- |
| solve | `solve.ts`, `effects.ts` | recipe DAG down to raw items, exact machine counts (`data/rational.ts`), effect of modules, beacons and quality |
| plan | `plan.ts` | one block per recipe, or several for overloaded ones; picks the direct-insertion producer for each consumer |
| block | `block.ts` | orients machines for their fluid boxes, picks the belt/pipe/via row stack for each side, sizes inserters, lays out DI cells (max-flow check) |
| place + route | `generate.ts`, `route.ts` | places blocks in a column, a row or several columns, builds nets, A* routing with undergrounds and splitters, widens channels until everything fits; `budget.ts` bounds the search |
| power | `power.ts` | pole coverage and copper wires |
| validate | `validate.ts` | independent belt/pipe checks on the final entities |
| serialize | `blueprint.ts` | 2.0 blueprint JSON, `0` + base64(deflate) |

If a block does not fit (too many inserters for one machine side), the generator drops direct
insertion for it, then tries the next machine able to craft the recipe (assembler 3 → 2 → 1 →
others). With `Belt: Auto` it picks the slowest belt tier that carries every flow.

## Settings that matter in game

- **Capacity bonus** is your "Inserter capacity bonus" research level. The default (2) gives
  non-bulk inserters a hand size of 2. If your save has less, set it, or inserters will
  under-deliver.
- **Bulk inserters where fast inserters cannot keep up**: lets the generator upgrade adjacent inserters to bulk inserters where fast
  ones are too slow.
- **Default assembling machine**: the assembler tier used for every assembler recipe. A machine
  picked for one recipe in the table overrides it.

## Known limits (MVP)

- Splitting feeds each consuming block from a single producing block, so blocks can be
  smaller than a belt would allow. Copies stop at 8, and a chain that would need more than
  200 blocks is refused. With fixed input tiles, each copy repeats them one copy further
  along the edge.
- A beacon reaches over one belt only: a side with beacons holds a single track, so most
  recipes get one row at most (the Messages panel says so). Recipes with beacons are not fed
  by direct insertion.
- Quality modules are not offered: they mix qualities on the belts. Belts, inserters and
  poles stay of normal quality.
- Biochambers burn nutrients, which the blueprint does not supply.
- A few very dense blocks (fusion reactor) leave no tile for a pole; validation reports it.
- 2D columns keep the production order, so a belt between distant columns takes a long way
  round unless rearranging happens to bring them closer.
- Tightening only shrinks channels, gaps and margins; the single-column layout is not
  tightened.
- Fluid connections on a machine's short side (electromagnetic plant making electrolyte)
  are piped through a one-tile gap beside each machine, so those lines are wider;
  only one short side may be in use, and not together with direct insertion. Foundry,
  cryogenic plant and biochamber are in the data but barely exercised.
- A pinned input needing more belts than tiles given fails with a message asking for more
  tiles; the snapping grid has not been checked in game yet.
- No byproduct recipes, no oil refining.
- Machines are rounded up per block, so a step split between a direct-insertion line and a
  shared block may use one more machine than the global ceiling.
- Assumes a crafting machine fills its fluid boxes in recipe ingredient order (water on the left
  input of a chemical plant making sulfur). Check this in game if a two-fluid recipe stalls.

## Credits

Recipe data and the icon atlas come from factoriolab (MIT); prototype geometry from the
factorio-blueprint-editor exporter (MIT). Factorio and its icons are © Wube Software.
