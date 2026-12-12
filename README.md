# Fable Quarto Engine

A Quarto [execution engine extension](https://quarto.org/docs/extensions/engine.html)
for [Fable](https://fable.io) (F# → JavaScript), in the spirit of the
built-in Observable engine: F# cells compile at render time, but nothing
is computed server-side — the reader's browser executes the emitted ESM,
so plots and DOM interactions stay fully client-side after publishing.

## Install

```bash
quarto add fradav/quarto-fable
```

Requirements: Quarto ≥ 1.11 and a .NET SDK (`dotnet`). The first render
restores the pinned `fable` CLI and its NuGet packages (a few tens of
seconds); the browser side needs network access for CDN module loads.

## Usage

````markdown
```{fable}
let squares n = [ 1 .. n ] |> List.map (fun x -> x * x)
display (squares 10)
```
````

This repository also contains a demo document that renders against the
extension in `_extensions/`. Serve it over http — module imports are
CORS-blocked on `file://`:

```bash
quarto preview example.qmd
```

Note: Quarto binds a single execution engine per document — a given
`.qmd` can use `{fable}` cells or `{fsharp}` cells (the
[`quarto-fsharp`](https://github.com/fradav/quarto-fsharp) engine), but
not both in the same file.

## How it works

- `src/fable.ts` (bundled to `_extensions/quarto-fable/fable.js`) collects
  all `{fable}` cells of a document and writes a Fable project into Quarto's
  temp directory: a shared `Prelude.fs` (the `display` API) plus one module per cell
  (`Cell001.fs`, `Cell002.fs`, …), each opening the prelude and all
  previous cells — so cross-cell bindings resolve through F# name
  resolution and Fable emits the matching ESM imports.
- The project is compiled with `dotnet fable` to unbundled browser ESM in
  a `<doc>_fable/` directory next to the output HTML.
- A generated `runner.mjs` is injected into the page header as
  `<script type="module">` and imports each cell module in document order,
  routing `display` payloads into per-cell `<div>`s and catching per-cell
  errors on the page.
- After compilation the engine scans the emitted JS for bare npm
  specifiers (e.g. the `date-fns` import inside Fable.DateFunctions) and
  injects an `<script type="importmap">` mapping each to
  `https://esm.sh/<pkg>` so the browser can resolve them.
- `_extensions/quarto-fable/assets/` holds the project scaffolding:
  `Prelude.fs`, `QuartoCells.fsproj` (references `Fable.Core` and
  `Fable.Browser.Dom`), and the `dotnet-tools.json` pinning the Fable CLI
  version.

## In cells

- `display value` sends output to the page: strings starting with `<`
  render as HTML, everything else as pretty JSON.
- `open Browser.Dom` gives typed DOM access (add more default Fable
  packages by editing the extension's `QuartoCells.fsproj`, at
  `_extensions/quarto-fable/assets/` in this repo or
  `_extensions/fradav/quarto-fable/assets/` in yours).
- Or import any Fable package from NuGet per-cell, REPL-style: the engine
  collects these lines from every cell and adds the packages to the
  generated project file. Note the npm side of such a package resolves
  at render time through an import map to esm.sh (latest version).

  ```fsharp
  #r "nuget: Fable.DateFunctions"
  open Fable.DateFunctions
  System.DateTime.Now.Format("EEEE, dd MMMM yyyy") |> display
  ```

- JS libraries load with dynamic import:

  ```fsharp
  open Fable.Core.JsInterop
  let lib: JS.Promise<obj> = importDynamic "https://esm.sh/chart.js@4/auto"
  lib?``then`` (fun (m: obj) -> …)
  ```

  Chart.js and other class-based libraries need `new`; express it with
  an `[<Emit("new $0($1, $2)")>]` helper (see `example.qmd`).
- Give Chart.js `"animation" ==> false` in its options: with animations
  enabled the first paint goes through `requestAnimationFrame`, which is
  suspended while the page is a background tab or an embedded webview —
  the canvas then stays blank until the view is focused.

## Limitations

- Cell code is wrapped in `module CellNNN` with a 4-space indent, so a
  cell cannot start with its own `module`/`namespace` declaration.
- JS runtime errors are not fed back to the kernel; the kernel is the
  browser. Rendering only validates that the cells compile.
- The `<doc>_fable/` assets directory is written next to the rendered
  HTML at the output-directory root.
- A `#r "nuget:"` line is recognized on any line whose trimmed start
  matches the directive, so a string literal beginning with one would
  false-positive. Import-map entries for npm dependencies of referenced
  packages always resolve to the latest CDN version; pin versions by
  editing the extension's `QuartoCells.fsproj` and serving the library
  yourself if you need reproducibility.

## Development

Edit `src/fable.ts`, then rebuild the bundle:

```bash
quarto call build-ts-extension src/fable.ts
```

(`src/deno.d.ts` and `src/quarto-types.d.ts` are editor-only shims; Quarto
supplies the real `Deno` and `@quarto/types` surfaces at runtime.)
