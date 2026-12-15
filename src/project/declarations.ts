/**
 * Declarations a type library makes for a project: types that depend on the
 * project, not only on the library.
 *
 * A definitions file says what every project sees the same way. Some types
 * cannot be written once: Roblox's `game` is the place a project builds, and
 * a script's `script` is that file's own instance. A library that knows how
 * to read those off the project names a module in its package.json —
 *
 *     "tilua": { "types": "index.d.tilua", "declarations": "declarations.mjs" }
 *
 * — and the parser, the compiler and the editor ask it, through the project's
 * host, for `.d.tilua` source to load after the libraries. The module is
 * loaded with `require` (an ES module without top-level `await` is fine), and
 * its default export is a `DeclarationsPlugin`:
 *
 *     // declarations.mjs
 *     // @ts-check
 *     /** @type {import("@tilua/parser").DeclarationsPlugin} *\/
 *     export default {
 *         project({ config, host }) {
 *             const text = host.readFile(join(config.directory, "tree.json"))
 *             return text === undefined ? undefined : { source: `declare tree: ${...}` }
 *         },
 *     }
 *
 * Everything a plugin reads, it reads through `host`: the editor records each
 * read, and asks again when one of them changes.
 */
import { createRequire } from "node:module"
import { parse } from "../ast/builders"
import type { Program } from "../ast/nodes"
import { analyzeScopes } from "../ast/analyzeScopes"
import { analyzeTypes } from "../ast/analyzeTypes"
import { markShownAsBase } from "../ast/typeModel"
import { libraryGlobals } from "../ast/libraryModules"
import { keyPosition, outputPathOf, type ConfigProblem, type TiluaConfig } from "./config"
import type { DeclarationsModule, TypeLibraries } from "./libraries"
import { nodeHost, type ProjectHost } from "./host"

export interface DeclarationsPlugin {
    /** What the project adds to the libraries' declarations, or `undefined`
     *  for nothing. Asked whenever a project is set up, so it should be quick
     *  when nothing changed; what it answers is parsed again only when its
     *  `source` is new. */
    project?(context: DeclarationsContext): DeclarationsAnswer | undefined
}

export interface DeclarationsContext {
    readonly config: TiluaConfig
    /** The library's own options, as this config has them. */
    readonly options: Readonly<Record<string, boolean | number | string | null | undefined>>
    /** How to read the project's files. */
    readonly host: ProjectHost
    /** The type names the libraries define: classes and aliases. */
    readonly classes: ReadonlySet<string>
    /** A class's members, its inherited ones included — empty for a name
     *  that is not a class. */
    membersOf(className: string): ReadonlySet<string>
    /** Does a library declare this global value? */
    declares(name: string): boolean
}

export interface DeclarationsAnswer {
    /** `.d.tilua` source every file of the project sees. */
    readonly source?: string
    /** Classes `source` declares that are shown as the class they extend:
     *  names only the plugin needs (one class per node of a tree), which mean
     *  nothing to a reader. Each is still its own type. */
    readonly shownAsBase?: readonly string[]
    /** `.d.tilua` source only one file sees — its `script`, say — or
     *  `undefined`. Asked with the file and the path the output of it is
     *  written to (`outputPathOf`), which is the same file without `outDir`. */
    fileSource?(file: { readonly source: string; readonly output: string }): string | undefined
    /** What is wrong, said in the config, at `option` when it is about one —
     *  or in `file`, when it is about a file the config names. */
    readonly problems?: readonly { readonly message: string; readonly option?: string; readonly file?: string; readonly line?: number; readonly column?: number }[]
}

/** What the libraries add to a project. */
export interface LibraryDeclarations {
    /** The project's declarations, after the libraries'. */
    readonly programs: readonly Program[]
    /** What only `file` (a source file of the project) sees. */
    fileDeclarations(file: string): readonly Program[]
    readonly problems: readonly ConfigProblem[]
}

const NONE: LibraryDeclarations = { programs: [], fileDeclarations: () => [], problems: [] }

/** Parsed sources, by text, least recently used first: a project's
 *  declarations are parsed again only when they change. */
const parsed = new Map<string, { program?: Program; problem?: string }>()
/** The length of every key in `parsed`, together. */
let parsedLength = 0
/** How much source `parsed` keeps besides the latest. A tree's declarations
 *  run to megabytes of text and parse to many times that, and a tree synced
 *  from Studio is a new text at each change: kept by count, a few dozen of
 *  them took the language server past its memory. A file's own declarations
 *  are a line each, and stay. */
const PARSED_BUDGET = 1_000_000
/** The libraries' classes, for the last set of libraries asked about. */
let classCache: { libs: readonly Program[]; classes: ReadonlySet<string>; membersOf: (name: string) => ReadonlySet<string> } | undefined

/**
 * Ask every library that makes declarations (`libraries.declarations`) what
 * it adds to the project `config` — `libs` being the libraries' parsed
 * definitions files, in `libraries.files`' order.
 */
export function libraryDeclarations(
    config: TiluaConfig,
    libraries: TypeLibraries,
    libs: readonly Program[],
    host: ProjectHost = nodeHost,
): LibraryDeclarations {
    if (!libraries.declarations.length) return NONE
    const problems: ConfigProblem[] = []
    const programs: Program[] = []
    const perFile: NonNullable<DeclarationsAnswer["fileSource"]>[] = []
    const known = librariesKnown(libs, config.noLib)
    const globals = new Set(libraryGlobals(libs))
    for (const module of libraries.declarations) {
        const plugin = loadPlugin(module, problems, config)
        if (!plugin?.project) continue
        let answer: DeclarationsAnswer | undefined
        try {
            answer = plugin.project({
                config, options: module.options, host,
                classes: known.classes, membersOf: known.membersOf,
                declares: name => globals.has(name),
            })
        } catch (error) {
            problems.push({ file: config.path, message: `'${module.from}' could not make its declarations: ${(error as Error).message}` })
            continue
        }
        if (!answer) continue
        for (const p of answer.problems ?? []) {
            const file = p.file ?? config.path
            const at = p.line !== undefined ? { line: p.line, column: p.column } : p.option && !p.file ? keyPosition(config.source, p.option) : {}
            problems.push({ file, message: p.message, ...at })
        }
        if (answer.source !== undefined) {
            const { program, problem } = parseDeclarations(answer.source, answer.shownAsBase)
            if (program) programs.push(program)
            else problems.push({ file: config.path, message: `'${module.from}' made declarations that do not parse: ${problem}` })
        }
        if (answer.fileSource) perFile.push(answer.fileSource.bind(answer))
    }
    if (!programs.length && !perFile.length && !problems.length) return NONE
    const files = new Map<string, readonly Program[]>()
    return {
        programs,
        problems,
        fileDeclarations(file) {
            let found = files.get(file)
            if (found) return found
            const output = outputPathOf(config, file)
            found = perFile.flatMap(ask => {
                const source = ask({ source: file, output })
                return source === undefined ? [] : parseDeclarations(source).program ?? []
            })
            files.set(file, found)
            return found
        },
    }
}

function parseDeclarations(source: string, shownAsBase?: readonly string[]): { program?: Program; problem?: string } {
    const key = shownAsBase?.length ? `${shownAsBase.join(",")}\n${source}` : source
    let entry = parsed.get(key)
    if (entry) {
        // Most recently used last.
        parsed.delete(key)
        parsed.set(key, entry)
    } else {
        try {
            const program = parse(source)
            if (shownAsBase?.length) {
                const names = new Set(shownAsBase)
                for (const statement of program.body.statements) {
                    if (statement.type !== "DeclareClassStatement" || !names.has(statement.name.name)) continue
                    statement.shownAsBase = true
                    markShownAsBase(statement.name.name)
                }
            }
            entry = { program }
        } catch (error) {
            entry = { problem: (error as Error).message }
        }
        parsed.set(key, entry)
        parsedLength += key.length
        for (const [old] of parsed) {
            if (old === key || parsedLength - key.length <= PARSED_BUDGET) break
            parsed.delete(old)
            parsedLength -= old.length
        }
    }
    return entry
}

function librariesKnown(libs: readonly Program[], noLib: boolean): NonNullable<typeof classCache> {
    if (classCache && sameLibraries(classCache.libs, libs)) return classCache
    // A copy, and no function made here sees `libs` itself: a caller may add
    // to that array afterwards — the language server adds these very
    // declarations — and `membersOf` would then keep the first project's
    // declarations, a whole instance tree, for as long as the process ran.
    const own = [...libs]
    const empty = parse("")
    const aliases = analyzeTypes(empty, analyzeScopes(empty, { noLib }), { libs: own, noLib, diagnostics: false }).aliases
    const members = new Map<string, ReadonlySet<string>>()
    classCache = {
        libs: own,
        classes: new Set(aliases.keys()),
        membersOf: name => {
            let found = members.get(name)
            if (!found) {
                const type = aliases.get(name)
                found = new Set(type?.kind === "object" ? type.properties.keys() : [])
                members.set(name, found)
            }
            return found
        },
    }
    return classCache
}

function sameLibraries(a: readonly Program[], b: readonly Program[]): boolean {
    return a.length === b.length && a.every((lib, i) => lib === b[i])
}

/** Each module, loaded once a process — or why it could not be. */
const plugins = new Map<string, { plugin?: DeclarationsPlugin; problem?: string }>()

function loadPlugin(module: DeclarationsModule, problems: ConfigProblem[], config: TiluaConfig): DeclarationsPlugin | undefined {
    let entry = plugins.get(module.file)
    if (!entry) {
        try {
            const loaded = createRequire(module.file)(module.file) as { default?: unknown }
            const value = loaded && typeof loaded === "object" && "default" in loaded ? loaded.default : loaded
            entry = value && typeof value === "object"
                ? { plugin: value as DeclarationsPlugin }
                : { problem: `'${module.from}': its declarations module exports no plugin` }
        } catch (error) {
            entry = { problem: `'${module.from}': cannot load its declarations module: ${(error as Error).message}` }
        }
        plugins.set(module.file, entry)
    }
    if (entry.problem) problems.push({ file: config.path, message: entry.problem })
    return entry.plugin
}
