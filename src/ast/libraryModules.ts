/**
 * Type libraries that are modules.
 *
 * A definitions file declares globals: `declare game: DataModel` is there in
 * every file of a project that loads it. One with an `export` at its top level
 * is a module instead, the way a TypeScript file with one is: nothing it
 * declares is global, and a file has what it exports by importing it —
 *
 *     -- @tilua-types/zod
 *     export type z.ZodIssue = { path: (string | number)[], message: string }
 *     export declare z: { string: () => z.ZodString, ... }
 *
 *     // a project's file
 *     import { z } from "zod"
 *
 * A type named under an exported value (`z.ZodIssue`) comes with the value:
 * imported as `import { z as s }`, it is `s.ZodIssue`.
 */
import type { Program, Statement } from "./nodes"

/** Is `program`, a definitions file, a module? */
export function isModuleLibrary(program: Program): boolean {
    // Asked of every definitions file by every module checked against it.
    let known = moduleLibraries.get(program)
    if (known === undefined) moduleLibraries.set(program, known = program.body.statements.some(isExported))
    return known
}

const moduleLibraries = new WeakMap<Program, boolean>()

function isExported(statement: Statement): boolean {
    switch (statement.type) {
        case "DeclareStatement": return statement.exported === true
        case "ExportTypeAliasStatement":
        case "ExportStatement":
        case "ExportNamedStatement":
        case "ExportAllStatement":
        case "ExportDefaultStatement":
            return true
        default:
            return false
    }
}

/** The global values `libs` declare: every `declare` of a definitions file
 *  that is not a module. */
export function libraryGlobals(libs: readonly Program[]): string[] {
    return libs.flatMap(lib => (isModuleLibrary(lib)
        ? []
        : lib.body.statements.flatMap(s => (s.type === "DeclareStatement" ? [s.name] : []))))
}

/** The values a module library exports, by name. */
export function libraryExportedValues(lib: Program): string[] {
    return lib.body.statements.flatMap(s => (s.type === "DeclareStatement" && s.exported ? [s.name] : []))
}

/** Every type name a module library declares, exported or not: its own, and
 *  read nowhere else without an import. */
export function libraryTypeNames(lib: Program): string[] {
    return lib.body.statements.flatMap(s => (s.type === "TypeAliasStatement" ? [s.name.name]
        : s.type === "ExportTypeAliasStatement" ? [s.alias.name.name]
        : []))
}

/** The type names a module library exports. */
export function libraryExportedTypes(lib: Program): string[] {
    return lib.body.statements.flatMap(s => (s.type === "ExportTypeAliasStatement" ? [s.alias.name.name] : []))
}
