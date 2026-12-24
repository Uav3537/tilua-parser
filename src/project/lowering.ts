/**
 * The contract between a type library and the compiler.
 *
 * A library's definitions file says what a value *is*; when what it gives is
 * not something the value already answers to, the library must also say how
 * it runs. `names:first()` is a call to a function when a library declares
 * `first` in an array's metatable and ships the Luau behind it — the compiler
 * lowers the language (`import`, `export`, `?.`, `a ? b : c`, destructuring,
 * spreads, and the methods of the language's own metatables, such as
 * `names:filter(f)`) and asks a library about what the library declared.
 *
 * These types are declarations only: nothing here runs, and the parser never
 * loads a lowering module. They live here so a library can be checked against
 * the same contract the compiler implements, without depending on the
 * compiler — in TypeScript, or by JSDoc in the JavaScript it ships:
 *
 *     // lowering.mjs, in a type library
 *     // @ts-check
 *     /** @type {import("@tilua/parser").LoweringPlugin} *\/
 *     const plugin = {
 *         runtime: { array: "local __NAME__ = {}\n..." },
 *         methodCall({ method, use }) {
 *             if (method === "first") return { callee: `${use("array")}.first` }
 *             return undefined
 *         },
 *     }
 *     export default plugin
 *
 * What a plugin runs to decide and to write — `luauString`, `isInstanceOf`,
 * `returnsTuple`, ... — is exported beside this contract (see `luau.ts` and
 * `loweringHelpers.ts`), so no plugin keeps a copy.
 */
import type { Type } from "../ast/typeModel"
import type { ModuleExports } from "../ast/analyzeTypes"
import type { BuildType } from "./config"

export interface LoweringPlugin {
    // A compiler may keep a file as an earlier build lowered it. The questions
    // about a global or an import that this answered there are asked again —
    // without the arguments' types — so what a library gathers from them is
    // whole; `methodCall` is not, and has to answer from its question alone.

    /** Luau the plugin needs in the output, by a key it chooses. Each is a
     *  file's worth of source, emitted once, at the top of the output, only if
     *  `use` asked for it. Two names in it are filled in by the compiler:
     *
     *   - `__NAME__`, the local the compiler gives this runtime;
     *   - `__LINES__`, an expression holding the bundle's line map —
     *     `{ [bundleLine] = { "src/a.tilua", sourceLine } }` — or `nil` when
     *     the output is not a bundle. It is what turns a line Luau reports at
     *     runtime back into a place in the project;
     *   - `__FAIL__`, the bundle's error reporter, or `nil` outside a bundle:
     *     a function that takes an error and returns it with the bundle's
     *     positions replaced by the project's, followed by a traceback of
     *     those. It is an `xpcall` handler — the one the entry runs under —
     *     so a runtime that runs a callback on a thread of its own can report
     *     that callback's errors the same way;
     *   - `__ARRAY__`, a function that writes a new table down as an array
     *     and answers it, so `typeof` tells it from an object;
     *   - `__ARRAYS__`, the record of every table written down as an array:
     *     `__ARRAYS__[t]` is true for `[]`, and nil for `{}`;
     *   - `__JSON__`, the language's JSON, which knows `[]` from `{}`:
     *     `encode(value)`, `decode(text)`, and `null` / `undefined`, values a
     *     table can hold where JSON has `null` or nothing.
     *
     *      local __NAME__ = {}
     *      function __NAME__.first(t) return t[1] end
     */
    readonly runtime?: Readonly<Record<string, string>>

    /** What `receiver:method(...)` becomes. Asked about a method a metatable
     *  gave the receiver only when this library declared that metatable, and
     *  about a method of the receiver's own always. `undefined` leaves a plain Luau
     *  method call, which is what a value that answers to the method itself
     *  wants — `text:upper()` reaches Lua's own. */
    methodCall?(call: MethodCall): MethodLowering | undefined

    /** What a call to a global — `print(...)`, `error(...)` — becomes. Asked
     *  only when the name really is the global: a local the author called
     *  `print` is theirs. `undefined` leaves the call as it was written. */
    globalCall?(call: GlobalCall): CallLowering | undefined

    /** What a global read as a value — `task.spawn(print, x)`, `local p =
     *  print` — becomes: a Luau expression, usually built from `use(...)`.
     *  There is no call site to describe here, so this is where a plugin
     *  that rewrites calls keeps the rest of the program consistent with it. */
    globalValue?(value: GlobalValue): string | undefined

    /** What a call of something this library exports — `z.string()` after
     *  `import { z } from "zod"` — becomes. Asked of the library imported
     *  alone, by the name it exports the value under, whatever the file
     *  calls it: `import { z as s }` and `s.string()` is still `z.string`.
     *  Only a module library is asked (its definitions file exports); with
     *  no module to load at runtime, an import of it is what this says.
     *  `undefined` asks `importValue` about the callee, and calls that. */
    importCall?(call: ImportCall): CallLowering | undefined

    /** What something this library exports, read as a value — `z`, or
     *  `z.string` handed along — becomes: a Luau expression. Also what a
     *  file that re-exports it (`export { z } from "zod"`) exports. A name
     *  this answers nothing for cannot be built. */
    importValue?(value: ImportValue): string | undefined

    /** What a file of the output hands to whoever loads it — a module's
     *  exports table: the entry's, for a bundle whose entry exports, and
     *  every module's with `"output": "files"`, where each is a file a script
     *  can require. Asked once a file, last library loaded first, and the
     *  first answer is taken; `undefined` returns `value` as it is. This is
     *  where a library for a Lua with types says what that table's type is
     *  (`@tilua-types/luau` casts it). */
    entryExports?(entry: EntryExports): EntryExportsLowering | undefined

    /** With `"output": "files"`, where the files end up in the host and how
     *  they reach each other there. Asked once a build, in the order the
     *  libraries load — a library's dependencies before it — each told what
     *  the ones before it answered (`layout.base`), so one can build on
     *  another's: add to its prelude, write a file beside its own. The last
     *  answer is taken; `undefined` keeps the one before. Without any, the
     *  files are where they are written and require each other by their
     *  paths from one another, as Luau reads them. A host that puts the
     *  output somewhere else — Roblox, through a Rojo project — answers here. */
    files?(layout: FilesLayout): FilesAnswer | undefined

    /** What the Lua the output runs on can write beyond Lua 5.1's syntax.
     *  The compiler knows only Lua: what it writes runs on Lua 5.1 to 5.4,
     *  LuaJIT and Luau alike, and a construct 5.1 has no syntax for — `+=`,
     *  `continue` — becomes what 5.1 does have. A library for a Lua with more
     *  (`@tilua-types/luau`, which `roblox` loads) names it here, and the
     *  compiler writes it as that Lua would. */
    readonly syntax?: readonly LuaSyntax[]
}

/** Syntax beyond Lua 5.1's, as a library says its Lua has it:
 *
 *   - `compoundAssignment`: `a += b`, and the rest of the operators;
 *   - `continue`: `continue` in a loop;
 *   - `ifExpression`: `if c then a else b` as an expression;
 *   - `floorDivision`: `a // b`;
 *   - `iteration`: `for _, v in t` walking a table itself, or what its
 *     `__iter` says;
 *   - `attributes`: `@native` and the like on a function;
 *   - `numberLiterals`: `1_000` and `0b1010` as written;
 *   - `requireByPath`: `require("./file")`, reading a path from the file
 *     that asks — how a bundle written as several files loads the others. */
export type LuaSyntax =
    | "compoundAssignment"
    | "continue"
    | "ifExpression"
    | "floorDivision"
    | "iteration"
    | "attributes"
    | "numberLiterals"
    | "requireByPath"

/** Where a call was written. */
export interface CallSite {
    /** The file, relative to the project root with `/` separators, or
     *  `undefined` when a single source was compiled with no name. */
    readonly file: string | undefined
    /** 1-based. */
    readonly line: number
    /** 1-based. */
    readonly column: number
}

/** What the compiler knows about one argument that the runtime will not. */
export interface ArgumentInfo {
    /** Its type, as the analyzer worked it out. */
    readonly type: Type | undefined
    /** That type as the editor would show it — `(x: number) => number` —
     *  so a library can print it without depending on this package. */
    readonly typeText: string | undefined
    /** The code it was written as, at the call. */
    readonly source: string
    /** For a name, the code of what it names — the value of `const f = ...`,
     *  or the whole `function f() { ... }` — when this file declares it. */
    readonly declaration?: string
    /** Written `...xs`. */
    readonly spread: boolean
}

/** What every hook is told about the project. */
export interface PluginContext {
    /** The options this library declares (`tilua.options` in its
     *  package.json), as the project's config sets them — or their defaults. */
    readonly options: Readonly<Record<string, boolean | number | string | null | undefined>>
    /** What the build is for. A compiler from before it says nothing: take
     *  anything but `"developing"` as production, so what a released program
     *  needs is only ever left out on purpose. */
    readonly type?: BuildType
}

/** What a hook that lowers a site of the program can do there. */
interface SiteContext extends PluginContext {
    /** Where it was written. */
    readonly at: CallSite
    /** Whether this build is `"output": "files"`. */
    readonly perFile: boolean
    /** Say this site cannot be built: it stops the build, at this site. */
    report(message: string): void
}

interface CallContext extends SiteContext {
    /** Each written argument, in order. */
    readonly arguments: readonly ArgumentInfo[]
    /** The local name the output gives one of `runtime`'s entries, emitting
     *  it if this is the first call that needed it. */
    use(runtime: string): string
}

export interface MethodCall extends CallContext {
    /** The name written after `:`. */
    readonly method: string
    /** The receiver's type, as the analyzer worked it out. `undefined` when
     *  nothing typed it, where a plugin should decline rather than guess. */
    readonly receiver: Type | undefined
    /** The receiver's name when it is a global — `console` in
     *  `console:log(x)` — and `undefined` for anything else, a local of the
     *  same name included. */
    readonly receiverGlobal: string | undefined
    /** How many arguments were written. */
    readonly argumentCount: number
}

export interface GlobalCall extends CallContext {
    /** The global called. */
    readonly name: string
}

export interface GlobalValue extends SiteContext {
    /** The global read. */
    readonly name: string
    use(runtime: string): string
}

export interface ImportCall extends CallContext {
    /** What is called, by the names the library exports it under:
     *  `z.string`. */
    readonly name: string
    /** The name the file imported the library by: `zod`, or
     *  `@tilua-types/zod`. */
    readonly module: string
}

export interface ImportValue extends SiteContext {
    /** What is read, by the names the library exports it under. */
    readonly name: string
    /** The name the file imported the library by. */
    readonly module: string
    use(runtime: string): string
}

export interface EntryExports extends PluginContext {
    /** The module whose exports these are, by its name in the output:
     *  `src/main`. */
    readonly module: string
    /** The Luau expression the file returns: the module's exports table. */
    readonly value: string
    /** What the entry exports, as a module that imports it sees it. */
    readonly exports: ModuleExports
    /** The syntax the output is written in: what the loaded libraries say
     *  their Lua has. */
    readonly syntax: readonly LuaSyntax[]
}

export interface EntryExportsLowering {
    /** Luau statements put at the top level of the file, before it
     *  returns — type aliases, say. */
    readonly statements?: readonly string[]
    /** The Luau expression returned instead of `value`. */
    readonly value: string
}

export interface FilesLayout extends PluginContext {
    /** The config's folder, absolute: where the project's own paths start. */
    readonly directory: string
    /** The folder the sources are under, absolute. */
    readonly rootDir: string
    /** The folder the output is written to, absolute. */
    readonly outDir: string
    /** Every file of the output but the runtime, as absolute paths. */
    readonly files: readonly string[]
    /** Where the runtime would go, absolute: `_tilua.luau` in `outDir`. */
    readonly runtime: string
    /** What the libraries asked before this one answered: the answer to
     *  build on, or `undefined` when none has. One that builds on it keeps
     *  what it does not change — `{ ...base, prelude(file) { ... } }` — and
     *  calls what it changes, so the libraries after it see both. */
    readonly base?: FilesAnswer
}

export interface FilesAnswer {
    /** Where `file` (absolute) ends up, as names from the top of the host's
     *  tree down: `["ReplicatedStorage", "Shared", "util"]`. A file that
     *  is the folder it is in (`init.luau`) is that folder. `undefined`
     *  leaves it where it is written. */
    place?(file: string): readonly string[] | undefined
    /** The alias a `require` names the top of that tree by — `"@game"` —
     *  for a file whose place starts somewhere else than the requiring
     *  file's. Without one every path is relative. */
    readonly root?: string
    /** Where the runtime goes instead, absolute, inside `outDir`: every
     *  file requires it, so it has to be where every one can reach. */
    readonly runtime?: string
    /** Luau run first in `file`, before it requires anything. */
    prelude?(file: string): string | undefined
    /** Luau run first in the runtime — the file every other requires —
     *  before anything of the runtime's own. */
    runtimePrelude?(): string | undefined
    /** Is `file` a script the host runs, rather than a module a `require`
     *  loads? Nothing may import one, and what it returns is not typed. */
    script?(file: string): boolean
    /** What is wrong with the layout: a file the host has no place for. */
    readonly problems?: readonly FilesProblem[]
    /** Files of the library's own to write with the output, asked once every
     *  module is lowered, so it knows what the program called. */
    output?(): Promise<FilesOutput>
}

export interface FilesProblem {
    readonly file?: string
    readonly message: string
    readonly severity?: "warning"
}

export interface FilesOutput {
    /** Each by its absolute path, inside `outDir`. */
    readonly files: readonly { readonly file: string; readonly code: string }[]
    readonly problems?: readonly FilesProblem[]
}

export interface CallLowering {
    /** What to call instead: a name, or a `table.member` path — usually built
     *  from `use(...)`. */
    readonly callee: string
    /** Luau expressions passed ahead of the written arguments — the call
     *  site, say, or a table of what the compiler knew about them. */
    readonly prepend?: readonly string[]
}

export interface MethodLowering extends CallLowering {
    /** Pass the receiver as the first argument, after `prepend`. Default:
     *  yes. */
    readonly passReceiver?: boolean
}
