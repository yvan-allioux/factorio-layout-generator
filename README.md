# Factorio Layout Generator

**[Open the generator](https://yvan-allioux.github.io/factorio-layout-generator/)** (runs in your browser, nothing to install)

Pick an item and a rate; get a compact, ratio-correct, powered Factorio 2.1 blueprint, with or
without the Space Age expansion, for the whole production chain, starting from plates and the
four oil-product fluids (water, heavy oil, light oil, petroleum gas).

- **Ratios**: exact rational solve of the recipe tree, then a whole number of machines per
  step. Belt lanes and inserter throughput are checked against the real rates. When a
  machine's sides cannot hold enough inserters, more machines share the work.
- **Space Age DLC** switch: a dozen recipes differ in a game without the expansion (artillery
  shells, level 3 modules, the atomic bomb...). Off, the generator uses the base game's recipes,
  items, machines and belts, without quality. A product only one of the two games has says so.
- **Several products**: one blueprint can deliver several items, each at its own rate (red and
  green science, for example). They share their intermediates, and each leaves on its own
  belt or pipe. A product that is also an ingredient of another one gets separate blocks for
  what leaves and for what is used inside.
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
  several columns, each with its own channel, and keeps the smallest result, long shapes being marked down, among a few column counts (one column
  included, which wins when the blocks are already wider than tall). Belts that change
  column go round the blocks through the gaps and margins; channels, gaps and margins widen
  together until everything routes, and the single column is the fallback.
- **What the search looks for**: the smallest blueprint first, then the shortest belts and
  pipes: 10 % less of them counts about as much as 3.5 % of size. Layouts where poles cannot
  reach everything are marked down.
- **Smallest size at any cost** (off by default): the area in tiles is all that counts, whatever
  the entities and the belts it takes. 2D may then come out longer than a square; Custom makes
  the free side as short as it can. Between two layouts of the same size, shorter belts win.
  Expect about 2 % less on average, 0 to 8 % depending on the chain: size already comes first
  without it, and a single run may even come out slightly larger.
- **Max compute time** (5 s by default, 1-600 s): the first layout is tightened (one channel, the
  block gaps or the margins narrowed by a tile, keeping each change that still routes and
  validates), the blocks are rearranged for most of the time, and the last 30 % goes to the
  belts alone. More time gives better results, up to a few minutes on long chains; a search
  stops early when nothing better turns up. The limit covers the whole search, every belt tier
  and copy count included; only when no layout has been found yet does it go on, for at most
  12 s more (3 s more for a 1 s limit). Since the search stops on the clock, the same settings
  can give slightly different layouts; `Settings.workLimit` counts router steps instead and
  always gives the same result.
- **Shorter belts and pipes**: a net routed early goes round others that are moved later. Each
  one is therefore routed again once everything is in place, then small groups of neighbours
  are taken out and routed again in another order, keeping what is shorter.
- **Rearrange blocks with the time left** (on by default): Row, 2D and Custom draw up thousands
  of arrangements by simulated annealing, judged by estimated size and belt length without
  routing them. The most promising ones are routed, tightened, and kept when they are better.
- **Searches** (one per processor core but one, 8 at most): the web UI runs several searches
  at once in web workers, each from another block order. The first layout shows after about a
  second, and better ones replace it as they are found.
- **Stop** ends the search and keeps the best blueprint so far. **Keep optimizing** goes on from
  there for 30 s to 5 min more, as often as you like: each search takes up its own best layout
  and tries other changes, so 5 s and then 15 s more come to about the same as 20 s at once.
  Changing a setting starts over.
- **Improvement charts**: the small button in the corner of the drawing shows size, entities and
  score over the compute time, live, or as a table. The score is what the search makes small and
  never goes up; entities can, when a smaller layout needs more belts.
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
  A belt column on the output edge joins the belts of each product: on one lane, or on both when half of
  them come from each side. Lines of other products pass under it. *Report an error* stops at "belt too slow".
- **Two items per belt**: when a machine needs more ingredients than its sides have belts,
  two items share one belt, one per lane. The router places the lane merge in the channel: a
  belt with nothing behind it, side-loaded from both sides (one item from each).
- **Power**: medium poles by default, greedy coverage plus a spanning tree of copper wires.
- **Validation**: every result is re-checked from the entities alone: which items can reach
  each belt tile, which fluids share a pipe network, whether every machine gets each of its
  ingredients and has its products taken away, and whether poles and wires reach everything
  in one network.

Raw inputs enter on one edge (green markers in the preview) and the products leave on the
opposite one (orange markers). The **Input side** compass picks that edge; the layout is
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

**Fixed output tiles**, off by default, does the same for the products: the Outputs table gets
a Tile column, counted the same way along the opposite edge, in the same frame as the inputs.
Belts to those tiles are routed and shortened with all the others, so they only take extra
columns where they must. One tile is enough for a product whose belts fit on one, `2,3` gives
it two. When its belts have to be joined first, or the chain is built in copies, that is done
once the layout is finished, and tiles count along the whole blueprint, copies included. A
product left without a tile moves aside when it is in the way. A tile given twice, outside the
Custom size, or too few tiles for the belts needed are reported as errors; one past the rest
of the blueprint makes it longer, with a warning.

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
node scripts/generate.ts automation-science-pack 1 logistic-science-pack 1 --map   # several products
node scripts/generate.ts processing-unit 0.5 --column --map
node scripts/generate.ts processing-unit 0.5 --row --map
node scripts/generate.ts processing-unit 0.5 --width 60 --map
node scripts/generate.ts electromagnetic-science-pack 0.5 --time 30
node scripts/generate.ts advanced-circuit 1 --side S --width 40 --pin iron-plate=2 --pin copper-plate=3 --out advanced-circuit=30
node scripts/generate.ts processing-unit 2            # --split or --copies to force one way, --no-parallel to refuse
node scripts/generate.ts advanced-circuit 2 --module productivity-module-3 --beacons 1 --beacon-module speed-module-3 --quality rare
node scripts/generate.ts artillery-shell 0.1 --no-dlc   # recipes of the game without Space Age
node scripts/generate.ts iron-gear-wheel 2 --recipe iron-gear-wheel=casting-iron-gear-wheel
node scripts/generate.ts processing-unit 0.5 --variant 3   # another search; --work 600000 for a repeatable one
node scripts/generate.ts electronic-circuit 5 --belt 1 --side S --assembler 2 --no-di
```

It prints the machine counts, validation result, an ASCII map (`--map`) and the blueprint
string. The UI's "Open in FBE" button opens the result in
[Factorio Blueprint Editor](https://fbe.factorygamefan.com) through the URL fragment, so the
blueprint never reaches a server.

## Game data

`src/data/game.json` and `public/icons.webp` (Space Age), `src/data/game-base.json` and
`public/icons-base.webp` (base game) are generated and committed. The recipes are those of
Factorio 2.1.25; the changelogs up to 2.1.28 change none. To rebuild them after a game update,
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
| report, resume | `progress.ts`, `Seed` in `generate.ts` | passes better layouts on while the search runs; a result carries what a later search needs to go on from it |
| refine | `refine.ts` | length of the belts and pipes, estimated before routing; routes nets again to shorten them |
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
- The spidertron of the base game takes eight different items, more than fit around a machine.
- A beacon reaches over one belt only: a side with beacons holds a single track, so most
  recipes get one row at most (the Messages panel says so). Recipes with beacons are not fed
  by direct insertion.
- Quality modules are not offered: they mix qualities on the belts. Belts, inserters and
  poles stay of normal quality.
- Biochambers burn nutrients, which the blueprint does not supply.
- A few very dense blocks (fusion reactor) leave no tile for a pole; validation reports it.
- The blocks that make the products share the last column, whatever the layout, so their belts
  leave straight away: with many products that column can set the height of the blueprint.
- Tightening only shrinks channels, gaps and margins; in the Column layout blocks keep their
  order and only the belts and pipes are improved.
- Fluid connections on a machine's short side (electromagnetic plant making electrolyte)
  are piped through a one-tile gap beside each machine, so those lines are wider;
  only one short side may be in use, and not together with direct insertion. Foundry,
  cryogenic plant and biochamber are in the data but barely exercised.
- A pinned input needing more belts than tiles given fails with a message asking for more
  tiles.
- Products always leave on the edge opposite the inputs.
- No byproduct recipes, no oil refining.
- Machines are rounded up per block, so a step split between a direct-insertion line and a
  shared block may use one more machine than the global ceiling.

## Credits

Recipe data and the icon atlas come from factoriolab (MIT); prototype geometry from the
factorio-blueprint-editor exporter (MIT). Factorio and its icons are © Wube Software.
Their notices are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). This is an unofficial
fan project, not affiliated with Wube Software.

## License

[MIT](LICENSE) for the code of this project.
