// Editor-only stand-ins for Quarto's Deno-side type surface (resolved at
// build time through Quarto's own `@quarto/types` import map). Loose on
// purpose: `quarto call build-ts-extension` performs the real checking.
// deno-lint-ignore-file no-explicit-any
declare module "@quarto/types" {
  export type QuartoAPI = any;
  export type MappedString = any;
  export type ExecutionTarget = any;
  export type ExecuteOptions = any;
  export type ExecuteResult = any;
  export type DependenciesOptions = any;
  export type PostProcessOptions = any;
  export type ExecutionEngineDiscovery = any;
  export type ExecutionEngineInstance = any;
  export type EngineProjectContext = any;
}
