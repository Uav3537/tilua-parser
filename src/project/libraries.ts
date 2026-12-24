/**
 * `types` in a config: which `.d.tilua` files to load, in order.
 *
 * Lua's standard library is always there, without being listed (see
 * `standardLibrary`; `"noLib": true` leaves it out). An entry names a type
 * library to load on top of it:
 *
 *   "roblox"               `@tilua-types/roblox`, or failing that a package
 *                          called `roblox` — a library of your own, published
 *                          under any name, is written the same way
 *   "@tilua-types/roblox"  a package by its full name; so is `"@me/types"`
 *   "@tilua-types/*"       every type library installed under that scope
 *                          (`*` stands for any part of the last segment)
 *   "./types"              a folder of the project (its `package.json`, or `index.d.tilua`)
 *   "./defs.d.tilua"       a file of the project
 *
 * A package is looked for in `node_modules` from the config's folder upward.
 * Its definitions file is `tilua.types` in its `package.json`, or
 * `index.d.tilua`. Any of its dependencies that are type libraries load first.
 * `@tilua-types/lua` is the one exception: what it declared is the standard
 * library now, so naming it — or depending on it, as `@tilua-types/roblox`
 * does — loads nothing a second time. With `noLib` it loads as it always did.
 * A later file adds to the names an earlier one declared rather than
 * replacing them, which is what makes those layers layers.
 *
 * A library may also add options to the config — what only it knows how to
 * act on. Its package.json declares them:
 *
 *   "tilua": {
 *       "lowering": "lowering.mjs",
 *       "options": {
 *           "typedExports": { "type": "boolean", "default": true, "description": "..." }
 *       }
 *   }
 *
 * and the config sets them beside its own (`"typedExports": false`). They are
 * checked here, where the libraries are known: a key no loaded library
 * declares is an unknown option, and a value of the wrong type is reported
 * and the default kept. What they mean is the library's lowering's to say;
 * it is handed its own (`LoweringModule.options`, `DeclarationsModule.options`).
 * An option declared `"nullable": true` also takes `null`.
 *
 * A library may also name `"declarations": "declarations.mjs"`: a module that
 * makes declarations from the project itself (see `declarations.ts`).
 *
 * A library whose definitions file exports (`export declare z: ...`) is a
 * module: nothing it declares is global, and a file imports what it exports —
 * `import { z } from "zod"`, or by the package's full name. It is not listed
 * in `types`. It is loaded when the project depends on it (its package.json's
 * dependencies) or a file imports it (`imports`), and its dependencies with
 * it, as any library's are.
 */
import { dirname, join, resolve } from "node:path"
import type { ConfigProblem, TiluaConfig } from "./config"
import { CONFIG_OPTIONS, keyPosition } from "./config"
import { nodeHost, type ProjectHost } from "./host"
import type { Program } from "../ast/nodes"
import { libraryExportedValues } from "../ast/libraryModules"

export interface TypeLibraries {
    /** Definitions files, dependencies before what depends on them. */
    readonly files: readonly string[]
    /** Lowering modules the libraries ship, in the same order. */
    readonly lowerings: readonly LoweringModule[]
    /** Declarations modules the libraries ship (`DeclarationsPlugin`), in
     *  the same order. */
    readonly declarations: readonly DeclarationsModule[]
    /** The options the libraries declare, in the order they were loaded. */
    readonly options: readonly LibraryOption[]
    /** The libraries that are modules, which a file imports. */
    readonly modules: readonly LibraryModule[]
    readonly problems: readonly ConfigProblem[]
}

/** A type library that is a module: nothing of it is global, and a file
 *  has what it exports by importing it. */
export interface LibraryModule {
    /** The package's name: `@tilua-types/zod`. */
    readonly name: string
    /** Each name an import may give it, the package's own first:
     *  `["@tilua-types/zod", "zod"]`. */
    readonly specifiers: readonly string[]
    /** Its definitions file, as its index in `files`. */
    readonly library: number
}

/** What a library's option may hold. */
export type LibraryOptionType = "boolean" | "number" | "string"

/** An option a type library adds to the config. */
export interface LibraryOption {
    readonly name: string
    readonly type: LibraryOptionType
    /** What it is when the config does not set it. */
    readonly default?: boolean | number | string
    /** The config may also set it to `null`: none. */
    readonly nullable?: boolean
    /** The only values it may take, where it is one of a few. */
    readonly values?: readonly (number | string)[]
    readonly description?: string
    /** The package that declares it. */
    readonly from: string
    /** What it is for this config: the config's value if that fits, else
     *  the default. */
    readonly value: boolean | number | string | null | undefined
}

/** A library's declarations module: JavaScript the parser loads and asks
 *  for declarations that depend on the project (see `DeclarationsPlugin`).
 *  `tilua.declarations` in the package.json names it. */
export interface DeclarationsModule {
    /** The JavaScript module to load. */
    readonly file: string
    /** The package it came from, for reporting. */
    readonly from: string
    /** The package's own options, as this config has them. */
    readonly options: Readonly<Record<string, boolean | number | string | null | undefined>>
}

/** A library's own lowering: JavaScript the compiler loads and asks what a
 *  call written against this library's types should become.
 *
 *  The library declares the *types* in its definitions file; this is the other
 *  half. `names:first()` is a call to a function only because the library that
 *  put `first` in an array's metatable says so and ships the Luau behind it —
 *  the compiler knows how to ask, and nothing about `first`.
 *
 *  `tilua.lowering` in the package.json names the module; what it must export
 *  is the compiler's business (see @tilua/compiler's `LoweringPlugin`). */
export interface LoweringModule {
    /** The JavaScript module to load. */
    readonly file: string
    /** The package it came from, for reporting. */
    readonly from: string
    /** The package's definitions file, as its index in `files` — what the
     *  analyzer names when a method comes from a metatable the package
     *  declared (`MethodSource`), so the compiler asks this lowering. */
    readonly library: number
    /** The package's own options, as this config has them — the default for
     *  one it does not set. */
    readonly options: Readonly<Record<string, boolean | number | string | null | undefined>>
    /** The package's name when it is a module library (`LibraryModule`):
     *  its lowering is needed only where a file imports it. */
    readonly module?: string
}

/** Where a library was reached from. */
type Reached = "types" | "dependency" | "import"

/**
 * The libraries `config` loads: those its `types` names, and the module
 * libraries the project depends on — or imports: `imports` are the names the
 * project's files import that are no file of its own (`"zod"`).
 */
export function resolveTypeLibraries(config: TiluaConfig, from: ProjectHost = nodeHost, imports: Iterable<string> = []): TypeLibraries {
    // The same package.json and definitions are asked for time and again.
    const texts = new Map<string, string | undefined>()
    const host: ProjectHost = {
        ...from,
        readFile(path) {
            if (!texts.has(path)) texts.set(path, from.readFile(path))
            return texts.get(path)
        },
    }
    const files: string[] = []
    const lowerings: (Omit<LoweringModule, "options"> & { directory: string })[] = []
    const declarationModules: (Omit<DeclarationsModule, "options"> & { directory: string })[] = []
    const modules: { name: string; file: string }[] = []
    const problems: ConfigProblem[] = []
    const loaded = new Set<string>()
    /** The packages seen, by folder: each is loaded once, however many list it. */
    const visited = new Set<string>()
    /** Every option declared, by name: the first package to declare it. */
    const declared = new Map<string, Omit<LibraryOption, "value">>()
    /** The names each package declares, by its folder. */
    const ownOptions = new Map<string, string[]>()

    const addFile = (file: string): void => {
        const key = pathKey(file)
        if (loaded.has(key)) return
        loaded.add(key)
        files.push(file)
    }

    /** A package folder: its dependencies' definitions, then its own. */
    const addPackage = (directory: string, entryFile: string, reached: Reached, entry?: string): void => {
        const key = pathKey(directory)
        if (visited.has(key)) return
        visited.add(key)
        // However it was reached — by name, by `@tilua-types/*`, by a path.
        const name = readJson(join(directory, "package.json"), host)?.name
        if (typeof name === "string" && builtIn(name)) return
        const module = isModuleFile(entryFile, host)
        if (module && reached === "types") {
            const shown = typeof name === "string" ? shortName(name) : entry ?? directory
            problems.push({
                file: config.path,
                message: `'${entry ?? shown}' is a module library: import it where it is used — import { ... } from "${shown}" — rather than list it in 'types'`,
                ...(entry !== undefined ? entryPosition(config, entry) : {}),
            })
        }
        for (const dependency of dependencyNames(directory, host)) {
            if (builtIn(dependency)) continue
            const found = findPackage(dependency, directory, host)
            if (found) addPackage(found.directory, found.file, "dependency")
        }
        addFile(entryFile)
        const moduleName = module ? (typeof name === "string" ? name : directory) : undefined
        if (moduleName !== undefined) modules.push({ name: moduleName, file: entryFile })
        const own = packageOptions(directory, host, problems, config)
        for (const option of own) {
            const before = declared.get(option.name)
            if (before && before.type !== option.type) {
                problems.push({
                    file: config.path,
                    message: `'${option.from}' and '${before.from}' both declare the option '${option.name}', as different types`,
                })
            } else if (!before) declared.set(option.name, option)
        }
        ownOptions.set(key, own.map(o => o.name))
        const lowering = loweringModule(directory, host, problems, config)
        const library = files.findIndex(file => pathKey(file) === pathKey(entryFile))
        if (lowering) lowerings.push({ ...lowering, library, directory: key, ...(moduleName !== undefined && { module: moduleName }) })
        const declarations = packageModule(directory, "declarations", host, problems, config)
        if (declarations) declarationModules.push({ ...declarations, directory: key })
    }

    /** The standard library's old package, which is built in unless `noLib`. */
    const builtIn = (name: string): boolean => !config.noLib && name === STANDARD_PACKAGE

    for (const entry of config.types) {
        const relative = entry.startsWith("./") || entry.startsWith("../") || entry.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry)
        if (relative) {
            const target = resolve(config.directory, entry)
            if (entry.endsWith(".tilua")) {
                if (host.readFile(target) !== undefined) addFile(target)
                else problems.push({ file: config.path, message: `Cannot find type library file '${entry}'`, ...entryPosition(config, entry) })
                continue
            }
            const file = packageEntry(target, host)
            if (file) addPackage(target, file, "types", entry)
            else problems.push({ file: config.path, message: `'${entry}' has no ${ENTRY_FILE} (or 'tilua.types' in its package.json)`, ...entryPosition(config, entry) })
            continue
        }

        if (entry.includes("*")) {
            const matched = matchPackages(entry, config.directory, host)
            if (matched === undefined) {
                problems.push({
                    file: config.path,
                    message: `'${entry}' needs the folders listed, and this tool cannot list them; name the libraries one by one`,
                    ...entryPosition(config, entry),
                })
            } else if (!matched.length) {
                problems.push({
                    file: config.path,
                    message: `No installed type library matches '${entry}'`,
                    ...entryPosition(config, entry),
                })
            }
            // A module library is imported, not loaded by `types`.
            for (const found of matched ?? []) if (!isModuleFile(found.file, host)) addPackage(found.directory, found.file, "types")
            continue
        }

        // A bare name is one of ours first, then whatever package has that
        // name — which is how a library someone else published is loaded. A
        // scoped name says where it is already.
        const names = entry.startsWith("@") ? [entry] : [`@tilua-types/${entry}`, entry]
        // `"lua"`: already there.
        if (builtIn(names[0])) continue
        const found = names.map(name => findPackage(name, config.directory, host)).find(Boolean)
        if (found) addPackage(found.directory, found.file, "types", entry)
        else {
            problems.push({
                file: config.path,
                message: names.length === 1
                    ? `Cannot find type library '${entry}'. Install it with: npm i -D ${entry}`
                    : `Cannot find type library '${names[0]}' or '${entry}'. Install it with: npm i -D ${names[0]}`,
                ...entryPosition(config, entry),
            })
        }
    }

    // The module libraries the project depends on, then those its files
    // import: what they declare is had by importing it, so loading one
    // makes nothing global.
    for (const dependency of projectDependencies(config.directory, host)) {
        if (builtIn(dependency)) continue
        const found = findPackage(dependency, config.directory, host)
        if (found && isModuleFile(found.file, host)) addPackage(found.directory, found.file, "dependency")
    }
    for (const specifier of imports) {
        const names = libraryPackageNames(specifier)
        if (!names) continue
        const found = names.map(name => findPackage(name, config.directory, host)).find(Boolean)
        if (found && isModuleFile(found.file, host)) addPackage(found.directory, found.file, "import")
    }

    // What the config sets, checked against what the libraries declare.
    const values = new Map<string, boolean | number | string | null | undefined>()
    for (const option of declared.values()) values.set(option.name, option.default)
    for (const [key, value] of Object.entries(config.libraryOptions)) {
        const at = keyPosition(config.source, key)
        const option = declared.get(key)
        if (!option) {
            const known = [...CONFIG_OPTIONS, ...declared.keys()]
            problems.push({ file: config.path, message: `Unknown option '${key}'. Options are: ${known.join(", ")}`, ...at })
            continue
        }
        const fits = (value === null && option.nullable === true) ||
            (typeof value === option.type && (!option.values || option.values.includes(value as number | string)))
        if (fits) values.set(key, value as boolean | number | string | null)
        else problems.push({ file: config.path, message: `'${key}' must be ${describeOption(option)} (an option of '${option.from}')`, ...at })
    }
    const options: LibraryOption[] = [...declared.values()].map(o => ({ ...o, value: values.get(o.name) }))
    const ownValues = (directory: string) => Object.fromEntries((ownOptions.get(directory) ?? []).map(name => [name, values.get(name)]))
    const withOptions: LoweringModule[] = lowerings.map(({ directory, ...lowering }) => ({ ...lowering, options: ownValues(directory) }))
    const declarations: DeclarationsModule[] = declarationModules.map(({ directory, ...module }) => ({ ...module, options: ownValues(directory) }))

    // Each name an import may give a module library: the package's full
    // name, and `zod` for `@tilua-types/zod` unless a package of that name
    // is one too.
    const fullNames = new Set(modules.map(m => m.name))
    const libraryModules: LibraryModule[] = modules.map(({ name, file }) => {
        const short = shortName(name)
        return {
            name,
            specifiers: short !== name && !fullNames.has(short) ? [name, short] : [name],
            library: files.findIndex(f => pathKey(f) === pathKey(file)),
        }
    })

    return { files, lowerings: withOptions, declarations, options, modules: libraryModules, problems }
}

/** Each name an import may give a module library, as its index in the
 *  libraries' files — what `analyzeTypes`'s `libraryModules` takes. */
export function libraryModuleIndex(libraries: Pick<TypeLibraries, "modules">): Map<string, number> {
    const out = new Map<string, number>()
    for (const module of libraries.modules) for (const specifier of module.specifiers) out.set(specifier, module.library)
    return out
}

/** Each value the module libraries export, with the name to import it from —
 *  the shortest a library has: `z` → `"zod"`. `libs` are the libraries'
 *  parsed definitions files, in `files`' order. What `analyzeScopes`'s
 *  `libraryExports` takes. */
export function libraryImportHints(libraries: Pick<TypeLibraries, "modules">, libs: readonly Program[]): Map<string, string> {
    const out = new Map<string, string>()
    for (const module of libraries.modules) {
        const lib = libs[module.library]
        if (!lib) continue
        const specifier = module.specifiers.reduce((a, b) => (b.length < a.length ? b : a))
        for (const name of libraryExportedValues(lib)) if (!out.has(name)) out.set(name, specifier)
    }
    return out
}

/** The packages a bare import names, in the order they are looked for —
 *  `"zod"`: ours, then a package of that name — or `undefined` for a path. */
export function libraryPackageNames(specifier: string): string[] | undefined {
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/") || /^[A-Za-z]:[\\/]/.test(specifier)) return undefined
    return specifier.startsWith("@") ? [specifier] : [`@tilua-types/${specifier}`, specifier]
}

/** `zod` for `@tilua-types/zod`; any other name as it is. */
function shortName(name: string): string {
    return name.startsWith("@tilua-types/") ? name.slice("@tilua-types/".length) : name
}

/** Is the definitions file `file` a module: does it export? Read from its
 *  text, without parsing it: an `export` at the start of a line. */
function isModuleFile(file: string, host: ProjectHost): boolean {
    const text = host.readFile(file)
    return text !== undefined && /^export\s/m.test(text)
}

/** What the nearest package.json at or above `directory` depends on, every
 *  kind of dependency together. */
function projectDependencies(directory: string, host: ProjectHost): string[] {
    let at = resolve(directory)
    for (;;) {
        const manifest = readJson(join(at, "package.json"), host)
        if (manifest) {
            const names = new Set<string>()
            for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
                const deps = manifest[field]
                if (deps && typeof deps === "object") for (const name of Object.keys(deps)) names.add(name)
            }
            return [...names]
        }
        const parent = dirname(at)
        if (parent === at) return []
        at = parent
    }
}

/** The options the package in `directory` declares, as far as they are
 *  declared well; a declaration that is not is reported and skipped. */
function packageOptions(
    directory: string,
    host: ProjectHost,
    problems: ConfigProblem[],
    config: TiluaConfig,
): Omit<LibraryOption, "value">[] {
    const manifest = readJson(join(directory, "package.json"), host)
    const declared = (manifest?.tilua as { options?: unknown } | undefined)?.options
    if (declared === undefined) return []
    const from = typeof manifest?.name === "string" ? manifest.name : directory
    const bad = (message: string): void => { problems.push({ file: config.path, message: `'${from}': ${message}` }) }
    if (!declared || typeof declared !== "object" || Array.isArray(declared)) {
        bad("'tilua.options' must be an object of options by name")
        return []
    }
    const out: Omit<LibraryOption, "value">[] = []
    for (const [name, raw] of Object.entries(declared)) {
        if ((CONFIG_OPTIONS as readonly string[]).includes(name) || name === "target") {
            bad(`the option '${name}' is the config's own, and cannot be declared again`)
            continue
        }
        const spec = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
        const type = spec.type
        if (type !== "boolean" && type !== "number" && type !== "string") {
            bad(`the option '${name}' needs a 'type': "boolean", "number" or "string"`)
            continue
        }
        const listed = spec.values
        const values = type !== "boolean" && Array.isArray(listed) && listed.every(v => typeof v === type)
            ? listed as (number | string)[] : undefined
        if (listed !== undefined && !values) bad(`the 'values' of the option '${name}' must be a list of ${type}s`)
        let fallback: boolean | number | string | undefined
        if (spec.default !== undefined) {
            if (typeof spec.default === type && (!values || values.includes(spec.default as number | string))) {
                fallback = spec.default as boolean | number | string
            } else bad(`the default of the option '${name}' is not a ${values ? "listed value" : type}`)
        }
        out.push({
            name, type, from,
            ...(fallback !== undefined && { default: fallback }),
            ...(values && { values }),
            ...(spec.nullable === true && { nullable: true }),
            ...(typeof spec.description === "string" && { description: spec.description }),
        })
    }
    return out
}

/** What an option's value has to be, in words. */
function describeOption(option: Omit<LibraryOption, "value">): string {
    const or = option.nullable ? ", or null" : ""
    if (option.values) return `one of: ${option.values.map(v => JSON.stringify(v)).join(", ")}${or}`
    return (option.type === "boolean" ? "true or false" : `a ${option.type}`) + or
}

/** The `tilua.lowering` of a package, if it has one. */
function loweringModule(
    directory: string,
    host: ProjectHost,
    problems: ConfigProblem[],
    config: TiluaConfig,
): Omit<LoweringModule, "library" | "options"> | undefined {
    return packageModule(directory, "lowering", host, problems, config)
}

/** The module a package's `tilua.<key>` names, if it names one. */
function packageModule(
    directory: string,
    key: "lowering" | "declarations",
    host: ProjectHost,
    problems: ConfigProblem[],
    config: TiluaConfig,
): { file: string; from: string } | undefined {
    const manifest = readJson(join(directory, "package.json"), host)
    const declared = (manifest?.tilua as Record<string, unknown> | undefined)?.[key]
    if (typeof declared !== "string") return undefined
    const from = typeof manifest?.name === "string" ? manifest.name : directory
    const file = resolve(directory, declared)
    if (host.readFile(file) === undefined) {
        problems.push({ file: config.path, message: `'${from}' names a ${key} module '${declared}', which is not there` })
        return undefined
    }
    return { file, from }
}

const ENTRY_FILE = "index.d.tilua"

/** Where Lua's standard library was a package of its own. */
const STANDARD_PACKAGE = "@tilua-types/lua"

/** The definitions file of the package in `directory`, if it is a type library. */
function packageEntry(directory: string, host: ProjectHost): string | undefined {
    const manifest = readJson(join(directory, "package.json"), host)
    const declared = (manifest?.tilua as { types?: unknown } | undefined)?.types
    const file = resolve(directory, typeof declared === "string" ? declared : ENTRY_FILE)
    return host.readFile(file) !== undefined ? file : undefined
}

/** `name` in `node_modules`, searching from `from` upward. */
function findPackage(name: string, from: string, host: ProjectHost): { directory: string; file: string } | undefined {
    let directory = resolve(from)
    for (;;) {
        const candidate = join(directory, "node_modules", ...name.split("/"))
        const file = packageEntry(candidate, host)
        if (file) return { directory: candidate, file }
        const parent = dirname(directory)
        if (parent === directory) return undefined
        directory = parent
    }
}

/** Every installed type library whose name `pattern` matches, in name order —
 *  from the nearest `node_modules` that has it. `undefined` when the host
 *  cannot list folders. Packages that are not type libraries are passed over:
 *  `@tilua/*` names the parser too. */
function matchPackages(
    pattern: string,
    from: string,
    host: ProjectHost,
): { directory: string; file: string }[] | undefined {
    if (!host.readDirectory) return undefined
    const slash = pattern.lastIndexOf("/")
    const scope = slash < 0 ? "" : pattern.slice(0, slash)
    const last = pattern.slice(slash + 1)
    const matches = new RegExp(`^${last.split("*").map(escapeRegExp).join(".*")}$`)
    const found = new Map<string, { directory: string; file: string }>()
    let directory = resolve(from)
    for (;;) {
        const folder = join(directory, "node_modules", ...(scope ? scope.split("/") : []))
        for (const name of host.readDirectory(folder) ?? []) {
            const full = scope ? `${scope}/${name}` : name
            if (!matches.test(name) || found.has(full)) continue
            const candidate = join(folder, name)
            const file = packageEntry(candidate, host)
            if (file) found.set(full, { directory: candidate, file })
        }
        const parent = dirname(directory)
        if (parent === directory) break
        directory = parent
    }
    return [...found.keys()].sort().map(name => found.get(name)!)
}

function escapeRegExp(text: string): string {
    return text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
}

function dependencyNames(directory: string, host: ProjectHost): string[] {
    const manifest = readJson(join(directory, "package.json"), host)
    const names = new Set<string>()
    for (const field of ["dependencies", "peerDependencies"]) {
        const deps = manifest?.[field]
        if (deps && typeof deps === "object") for (const name of Object.keys(deps)) names.add(name)
    }
    return [...names]
}

function readJson(path: string, host: ProjectHost): Record<string, unknown> | undefined {
    const text = host.readFile(path)
    if (text === undefined) return undefined
    try {
        const value = JSON.parse(text)
        return value && typeof value === "object" ? value : undefined
    } catch {
        return undefined
    }
}

/** Where `entry` is written in the config, for pointing a problem at it. */
function entryPosition(config: TiluaConfig, entry: string): { line?: number; column?: number } {
    return keyPosition(config.source, entry)
}

function pathKey(path: string): string {
    const normalized = resolve(path)
    return process.platform === "win32" ? normalized.toLowerCase() : normalized
}
