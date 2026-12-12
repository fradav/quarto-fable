/*
 * fable.ts
 *
 * Quarto execution engine for Fable (F# -> JavaScript) code cells,
 * in the spirit of the built-in Observable engine: nothing is computed
 * server-side. At render time every `{fable}` cell becomes one F# module
 * (`CellNNN.fs`) in a scratch project that also contains a shared
 * `QuartoFable` prelude; the project is compiled with `dotnet fable` to
 * unbundled browser ESM. A generated `runner.mjs` imports the cell modules
 * in document order in the *browser*, so cells are stateful across the
 * document and everything stays fully interactive client-side (plots,
 * DOM, dynamic `import()` of JS libraries from CDNs). Bare npm specifiers
 * emitted by referenced Fable packages are resolved through a generated
 * import map.
 *
 * Cells publish results with `display value` (provided by the prelude);
 * strings that look like HTML are injected as HTML, everything else is
 * rendered as pretty-printed text into the cell's output <div>.
 */

// Type imports from Quarto via import map
import type {
  DependenciesOptions,
  EngineProjectContext,
  ExecuteOptions,
  ExecuteResult,
  ExecutionEngineDiscovery,
  ExecutionEngineInstance,
  ExecutionTarget,
  MappedString,
  PostProcessOptions,
  QuartoAPI,
} from "@quarto/types";

let quarto: QuartoAPI;

const kEngineName = "fable";
const kCellLanguage = "fable";
const kCompileTimeoutMs = 300_000;

function extDir(): URL {
  // assets ship alongside the engine bundle
  return new URL("assets/", import.meta.url);
}

function assetPath(name: string): string {
  const override = Deno.env.get("QUARTO_FABLE_ASSET_DIR");
  const url = new URL(name, override ? (override.endsWith("/") ? override : override + "/") : extDir());
  return decodeURIComponent(url.pathname);
}

function pad(n: number): string {
  return String(n).padStart(3, "0");
}

function indent(code: string): string {
  return code
    .split("\n")
    .map((line) => {
      // compiler directives must stay at column 0
      if (/^\s*#/.test(line)) return line.trim();
      return line.trim() === "" ? line : "    " + line;
    })
    .join("\n");
}

const kNugetLine = /^[ \t]*#r[ \t]+"nuget:/;

/**
 * Wrap one cell's source as an F# module. The module opens the prelude and
 * every previously executed cell module, so cross-cell bindings resolve by
 * FSC name resolution and Fable emits the corresponding ESM imports.
 * `#r "nuget: …"` import lines are consumed here: the package goes into the
 * generated project file, and the directive itself would be offside inside
 * the indented module body.
 */
function cellModule(name: string, source: string, prior: string[]): string {
  const body = source
    .split("\n")
    .filter((line) => !kNugetLine.test(line))
    .join("\n");
  const opens = ["QuartoFable", ...prior]
    .map((m) => `    open ${m}`)
    .join("\n");
  return `/// Quarto fable cell ${name}\nmodule ${name}\n\n${opens}\n\n${
    indent(body)
  }\n`;
}

/** Scan cell code for `#r "nuget: Pkg[, Version]"` lines (REPL-style
 * library imports) and collect them for the generated project file. */
const kNugetRef = /^#r\s+"nuget:\s*([^",\s]+)\s*(?:,\s*([^"]+?))?\s*"\s*$/;

function collectNuGetRefs(code: string, into: Map<string, string>): void {
  for (const raw of code.split("\n")) {
    const m = kNugetRef.exec(raw.trimStart());
    if (m) into.set(m[1], (m[2] ?? "*").trim());
  }
}

/** Scan compiled JS for bare ESM specifiers (npm packages that Fable
 * libraries such as Fable.DateFunctions import, e.g. `date-fns`). The
 * browser cannot resolve these, so the engine emits an import map to a
 * CDN for them, in the spirit of the Fable REPL's pre-wired library URLs. */
const kImportSpec = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

function barePackageName(spec: string): string | undefined {
  if (spec.startsWith(".") || spec.startsWith("/") || /^[a-z]+:/i.test(spec)) {
    return undefined;
  }
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

async function scanBareImports(dir: string): Promise<Set<string>> {
  const found = new Set<string>();
  for await (const entry of Deno.readDir(dir)) {
    const path = dir + "/" + entry.name;
    if (entry.isDirectory) {
      for (const s of await scanBareImports(path)) found.add(s);
    } else if (/\.(m?js)$/.test(entry.name)) {
      const src = await Deno.readTextFile(path);
      for (const m of src.matchAll(kImportSpec)) {
        const pkg = barePackageName(m[1]);
        if (pkg) found.add(pkg);
      }
    }
  }
  return found;
}

function importMapScript(packages: Set<string>): string {
  if (packages.size === 0) return "";
  const imports: Record<string, string> = {};
  for (const pkg of packages) {
    imports[pkg] = "https://esm.sh/" + pkg;
    imports[pkg + "/*"] = "https://esm.sh/" + pkg + "/*";
  }
  return `<script type="importmap">${JSON.stringify({ imports })}</script>\n`;
}

function fsprojXml(
  cellFiles: string[],
  template: string,
  packages: Map<string, string>,
): string {
  const includes = ["Prelude.fs", ...cellFiles]
    .map((f) => `    <Compile Include="${f}" />`)
    .join("\n");
  const pkgs = [...packages.entries()]
    .map(([name, version]) =>
      `    <PackageReference Include="${name}" Version="${version}" />`
    )
    .join("\n");
  return template
    .replace("{COMPILE_ITEMS}", includes)
    .replace("{PACKAGES}", pkgs);
}

function runnerJs(moduleNames: string[]): string {
  return `// Generated by the Quarto fable engine. Imports cell modules in
// document order; display() results land in the matching output div.
globalThis.__quartoFableDisplay = (p) => {
  const div = document.getElementById("quarto-fable-" + p.cellId);
  if (!div) return;
  const v = p.value;
  if (typeof v === "string" && v.trim().startsWith("<")) {
    div.insertAdjacentHTML("beforeend", v);
  } else {
    const text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
    const pre = document.createElement("pre");
    pre.className = "cell-output";
    pre.textContent = text;
    div.appendChild(pre);
  }
};

function fail(cellId, err) {
  const div = document.getElementById("quarto-fable-" + cellId);
  const msg = String((err && err.stack) || err);
  if (div) {
    const pre = document.createElement("pre");
    pre.className = "cell-output cell-output-stderr";
    pre.textContent = msg;
    div.appendChild(pre);
  } else {
    console.error("[fable] " + cellId + ": " + msg);
  }
}

const modules = ${JSON.stringify(moduleNames)};

try {
  const prelude = await import("./Prelude.js");
  for (const name of modules) {
    prelude.setCellId(name);
    try {
      await import("./" + name + ".js");
    } catch (err) {
      // keep later cells running against the state built so far
      fail(name, err);
    }
  }
} catch (err) {
  fail("Prelude", err);
}
`;
}

/** Offsets of each line start in `md` (index 0 = line 1). */
function lineStarts(md: string): number[] {
  const starts = [0];
  for (let i = 0; i < md.length; i++) {
    if (md[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

/** Character span of a cell (including its fences) within the markdown. */
function cellSpan(
  md: string,
  starts: number[],
  cellStartLine: number,
  verbatim: string,
): [number, number] {
  const start = starts[cellStartLine - 1] ?? 0;
  const vi = md.indexOf(verbatim, start);
  if (vi >= 0) return [vi, vi + verbatim.length];
  const n = verbatim.split("\n").length;
  return [start, starts[cellStartLine - 1 + n] ?? md.length];
}

/** Replace non-overlapping [start,end) spans of `md` with new text. */
function splice(
  md: string,
  repls: { start: number; end: number; text: string }[],
): string {
  repls.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const r of repls) {
    if (r.start < cursor) continue;
    out += md.slice(cursor, r.start) + r.text;
    cursor = r.end;
  }
  return out + md.slice(cursor);
}

async function run(cmd: string[], cwd: string, label: string): Promise<void> {
  const proc = new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd,
    stdout: "piped",
    stderr: "piped",
    timeout: kCompileTimeoutMs,
  });
  const { success, stdout, stderr } = await proc.output();
  if (!success) {
    const detail = new TextDecoder().decode(stderr) ||
      new TextDecoder().decode(stdout);
    throw new Error(`${label} failed:\n${cmd.join(" ")}\n${detail}`);
  }
}

const fableEngineDiscovery: ExecutionEngineDiscovery = {
  init: (quartoAPI: QuartoAPI) => {
    quarto = quartoAPI;
  },

  name: kEngineName,
  defaultExt: ".qmd",
  defaultYaml: () => [],
  defaultContent: () => [
    "```{" + kCellLanguage + "}",
    "let xs = [ 1..10 ]",
    "display (xs |> List.map (fun x -> x * x))",
    "```",
  ],
  validExtensions: () => [],

  claimsFile: (_file: string, _ext: string) => false,

  claimsLanguage: (language: string): boolean => {
    return language.toLowerCase() === kCellLanguage;
  },

  canFreeze: false,
  generatesFigures: false,

  launch: (context: EngineProjectContext): ExecutionEngineInstance => {
    // relative path (from the rendered HTML) to the compiled module dir,
    // remembered for dependencies()
    let jsDir = "";

    return {
      name: kEngineName,
      canFreeze: false,

      markdownForFile(file: string): Promise<MappedString> {
        return Promise.resolve(quarto.mappedString.fromFile(file));
      },

      target: (file: string, _quiet?: boolean, markdown?: MappedString) => {
        const md = markdown ?? quarto.mappedString.fromFile(file);
        const target: ExecutionTarget = {
          source: file,
          input: file,
          markdown: md,
          metadata: quarto.markdownRegex.extractYaml(md.value),
        };
        return Promise.resolve(target);
      },

      partitionedMarkdown: (file: string) => {
        return Promise.resolve(
          quarto.markdownRegex.partition(Deno.readTextFileSync(file)),
        );
      },

      execute: async (options: ExecuteOptions): Promise<ExecuteResult> => {
        const chunks = await quarto.markdownRegex.breakQuartoMd(
          options.target.markdown,
        );

        const defaultEcho = options.format?.execute?.echo !== false;

        const scratch = options.tempDir + "/fable";
        const projDir = scratch + "/proj";
        // Compiled modules live in the render output directory, named
        // `<doc>_fable`, so the page can import them by relative path.
        const input = options.target.input ?? "";
        const base = (typeof context?.getOutputDirectory === "function"
          ? context.getOutputDirectory()
          : undefined) ??
          input.slice(0, Math.max(0, input.lastIndexOf("/")));
        const docName = input.slice(input.lastIndexOf("/") + 1).replace(
          /\.[^.]*$/,
          "",
        ) || "quarto";
        const modDirName = docName + "_fable";
        const outDir = base + "/" + modDirName;
        jsDir = modDirName;

        const original = options.target.markdown.value;
        const starts = lineStarts(original);
        const replacements: { start: number; end: number; text: string }[] = [];
        const moduleNames: string[] = [];
        const cellPackages = new Map<string, string>();
        let n = 0;

        for (const cell of chunks.cells) {
          const isOurs = typeof cell.cell_type === "object" &&
            cell.cell_type.language?.toLowerCase() === kCellLanguage;
          if (!isOurs) continue;
          n++;
          const name = "Cell" + pad(n);
          const opts = cell.options ?? {};
          const echo = opts.echo !== undefined
            ? opts.echo !== false
            : defaultEcho;
          const eval_ = opts.eval !== undefined ? opts.eval !== false : true;

          let block = "";
          if (echo) {
            block += "\n```{.fsharp}\n" + cell.source.value.trimEnd() + "\n```\n\n";
          }
          if (eval_) {
            moduleNames.push(name);
            collectNuGetRefs(cell.source.value, cellPackages);
            await Deno.mkdir(projDir, { recursive: true });
            await Deno.writeTextFile(
              projDir + "/" + name + ".fs",
              cellModule(name, cell.source.value, moduleNames.slice(0, -1)),
            );
            block +=
              `\n<div id="quarto-fable-${name}" class="fable-cell-output"></div>\n\n`;
          }
          const [start, end] = cellSpan(
            original,
            starts,
            cell.cellStartLine,
            cell.sourceVerbatim.value,
          );
          replacements.push({ start, end, text: block });
        }

        const includes: Record<string, string[]> = {};
        if (moduleNames.length > 0) {
          // assemble the scratch project: tools manifest, prelude, fsproj
          await Deno.mkdir(scratch + "/.config", { recursive: true });
          await Deno.copyFile(
            assetPath("dotnet-tools.json"),
            scratch + "/.config/dotnet-tools.json",
          );
          await Deno.copyFile(assetPath("Prelude.fs"), projDir + "/Prelude.fs");
          const template = await Deno.readTextFile(
            assetPath("QuartoCells.fsproj"),
          );
          await Deno.writeTextFile(
            projDir + "/QuartoCells.fsproj",
            fsprojXml(
              moduleNames.map((m) => m + ".fs"),
              template,
              cellPackages,
            ),
          );

          // restore the pinned fable CLI, then compile to browser ESM
          await Deno.remove(outDir, { recursive: true }).catch(() => {});
          await run(["dotnet", "tool", "restore"], scratch, "dotnet tool restore");
          await run(
            ["dotnet", "fable", "proj", "-o", outDir],
            scratch,
            "dotnet fable",
          );

          // runner + module script; an import map (before the first module
          // script, as the spec requires) resolves any bare npm specifiers
          // emitted by referenced Fable packages against a CDN
          await Deno.writeTextFile(outDir + "/runner.mjs", runnerJs(moduleNames));
          const bareImports = await scanBareImports(outDir);
          const includeFile = scratch + "/fable-include.html";
          await Deno.writeTextFile(
            includeFile,
            importMapScript(bareImports) +
              `<script type="module" src="${jsDir}/runner.mjs"></script>\n`,
          );
          includes["include-in-header"] = [includeFile];
        }

        return {
          engine: kEngineName,
          markdown: splice(original, replacements),
          supporting: [],
          filters: [],
          includes,
        };
      },

      dependencies: (_options: DependenciesOptions) => {
        return Promise.resolve({ includes: {} });
      },

      postprocess: async (_options: PostProcessOptions) => {
        await Promise.resolve();
      },
    };
  },
};

export default fableEngineDiscovery;
