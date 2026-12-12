/// Shared runtime support module imported by every cell module.
module QuartoFable

open Fable.Core
open Fable.Core.JsInterop

/// Identity of the cell currently being executed.
/// The browser runtime sets this before importing each cell module.
let mutable currentCellId: string = ""

/// Sets the current cell id (called by the runtime before each cell import).
let setCellId (id: string): unit = currentCellId <- id

/// Low-level call into the JS global installed by the Quarto runtime.
/// Payload shape: { cellId: string, value: obj }
[<Emit("globalThis.__quartoFableDisplay($0)")>]
let emitDisplay (payload: obj): unit = failwith "JS only"

/// Displays a value using the runtime-supplied global function.
let display (x: obj): unit =
    let payload =
        createObj
            [ "cellId" ==> currentCellId
              "value" ==> x ]

    emitDisplay payload