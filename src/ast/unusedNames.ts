import type { Program, ImportStatement, TypeAliasStatement, TypeReference, ObjectPattern } from "./nodes"
import type { Binding, DeclarationNode, ScopeAnalysis } from "./analyzeScopes"

/** A name nothing uses, and what to point at: where it is declared — or the
 *  whole `import`, when nothing it brings in is used. */
export interface UnusedName {
    readonly node: DeclarationNode | TypeAliasStatement["name"] | ImportStatement
    readonly message: string
    /** `"parameter"`, or `"local"` for anything else: which of
     *  `noUnusedParameters` and `noUnusedLocals` makes an error of it. */
    readonly kind: "local" | "parameter"
}

/**
 * The names `program` declares and never uses: variables, parameters,
 * functions, classes, imports and type aliases, as TypeScript's editor dims
 * them. Writing to a name is no use of it, and neither is a function or class
 * naming itself.
 *
 * Left alone: what is exported, a name that starts with `_`, the counter of a
 * numeric `for` (a loop that repeats has no other way to be written), a
 * parameter called `self`, which a metamethod is handed whatever it does, and what
 * `{ a, ...rest }` takes out of `rest`.
 *
 * Not for a definitions file, whose types are there for others.
 */
export function unusedNames(program: Program, scopes: ScopeAnalysis): UnusedName[] {
    const exported = new Set<object>()
    const imports: ImportStatement[] = []
    const aliases: TypeAliasStatement["name"][] = []
    // Types are found by name and not by scope: a name written as a type
    // anywhere keeps every declaration of it, which can only miss one.
    const typeNames = new Set<string>()

    const walk = (value: unknown, inside: readonly string[]): void => {
        if (!value || typeof value !== "object") return
        if (Array.isArray(value)) {
            for (const item of value) walk(item, inside)
            return
        }
        const node = value as { type?: string } & Record<string, unknown>
        switch (node.type) {
            case "TypeReference": {
                const reference = value as TypeReference
                const name = reference.namespace ?? reference.base
                if (!inside.includes(name)) typeNames.add(name)
                break
            }
            case "ImportStatement":
                imports.push(value as ImportStatement)
                return
            case "ExportStatement": {
                const { declaration } = node as { declaration: { name: object } }
                noteExported(declaration.name, exported)
                break
            }
            case "ExportDefaultStatement": {
                const { declaration } = node as { declaration: { type: string; name?: object } }
                if (declaration.type === "ClassDeclaration" && declaration.name) exported.add(declaration.name)
                break
            }
            case "ExportNamedStatement":
                if (!node.source) for (const s of node.specifiers as { local: { name: string } }[]) typeNames.add(s.local.name)
                return
            case "ExportTypeAliasStatement":
                walk((node.alias as TypeAliasStatement), inside)
                aliases.pop()
                return
            case "TypeAliasStatement": {
                const alias = value as TypeAliasStatement
                const own = [...inside, alias.name.name]
                walk(alias.generics, own)
                walk(alias.definition, own)
                walk(alias.interface, own)
                // Last, so that an `export` around it can take it back.
                aliases.push(alias.name)
                return
            }
            case "ClassDeclaration":
                inside = [...inside, (node.name as { name: string }).name]
                break
        }
        for (const key of Object.keys(node)) {
            if (key !== "line" && key !== "column" && key !== "docs") walk(node[key], inside)
        }
    }
    walk(program.body, [])

    const unused = new Map<object, UnusedName["kind"]>()
    for (const binding of scopes.bindings.values()) {
        const node = binding.declarationNode
        if (node && !exported.has(node) && isUnused(binding, typeNames)) unused.set(node, binding.kind === "param" || binding.kind === "self" ? "parameter" : "local")
    }

    const found: UnusedName[] = []
    const wholeImports = new Set<object>()
    for (const statement of imports) {
        const names = [
            ...(statement.defaultImport ? [statement.defaultImport] : []),
            ...(statement.namespaceImport ? [statement.namespaceImport] : []),
            ...statement.specifiers.map(s => s.local),
        ]
        if (!names.length || !names.every(name => unused.has(name))) continue
        for (const name of names) wholeImports.add(name)
        found.push({
            node: statement,
            message: names.length === 1 ? neverUsed(names[0].name) : "Nothing this imports is used",
            kind: "local",
        })
    }
    for (const [node, kind] of unused as Map<DeclarationNode, UnusedName["kind"]>) {
        if (!wholeImports.has(node)) found.push({ node, message: neverUsed(node.name), kind })
    }
    for (const name of aliases) {
        if (!typeNames.has(name.name) && !name.name.startsWith("_")) found.push({ node: name, message: neverUsed(name.name), kind: "local" })
    }
    return found.sort((a, b) => a.node.line.start - b.node.line.start || a.node.column.start - b.node.column.start)
}

const neverUsed = (name: string): string => `'${name}' is declared but never used`

function isUnused(binding: Binding, typeNames: ReadonlySet<string>): boolean {
    if (binding.isRead || binding.name.startsWith("_")) return false
    if (binding.kind === "global" || binding.kind === "for-numeric") return false
    if (binding.kind === "param" || binding.kind === "self") {
        return !(binding.declarationNode as { implicit?: boolean }).implicit && binding.name !== "this" && binding.name !== "self"
    }
    // What `@deprecated` names is what an editor offers in its place, and may
    // be imported for that alone.
    if (binding.docReferences?.length) return false
    return binding.declaredBy === undefined || binding.declaredBy === "function" || !typeNames.has(binding.name)
}

/** Every name a declaration's target brings in. */
function noteExported(target: object, into: Set<object>): void {
    const { type } = target as { type: string }
    if (type !== "ObjectPattern" && type !== "ArrayPattern") {
        into.add(target)
        return
    }
    const { properties, elements, rest } = target as Partial<Pick<ObjectPattern, "properties">> & { elements?: ({ value: object } | null)[]; rest?: object }
    for (const item of properties ?? elements ?? []) if (item) noteExported(item.value, into)
    if (rest) noteExported(rest, into)
}
