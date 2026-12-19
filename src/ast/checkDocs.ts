/**
 * Documentation as the checker reads it: which names are documented, whether
 * what a tag says is so, and each use of something `@deprecated`.
 */
import type { BindingId, ScopeAnalysis } from "./analyzeScopes"
import type { ModuleExports, TypeDiagnostic } from "./analyzeTypes"
import { checkFunctionTags, docsOfAll, writtenParams, type Documented, type DocumentedField } from "./docs"
import type {
    BaseNode, ClassLike, ClassMember, Docs, Expression, Identifier, ImportStatement,
    MemberExpression, MethodCallExpression, ObjectPattern, ObjectPatternProperty, Program, Statement, TableExpression, TypeNode, TypeReference,
} from "./nodes"
import { isAssignable, widen, type FunctionType, type ObjectProperty, type Type } from "./typeModel"

/** What the checks read of the analysis they follow. */
export interface DocsContext {
    readonly program: Program
    readonly scopes: ScopeAnalysis
    readonly typeOf: ReadonlyMap<Expression, Type>
    readonly patternSourceType: ReadonlyMap<ObjectPattern, Type>
    readonly aliases: ReadonlyMap<string, Type>
    /** Calls settled on one signature of several, and that one's docs. */
    readonly deprecatedCalls: ReadonlyMap<Expression, Docs>
    /** Whether every name a file can use is known. */
    readonly knowsNames: boolean
    bindingIdByName(name: string, node: BaseNode): BindingId | undefined
    typeOfBinding(id: BindingId): Type | undefined
    globalType(name: string): Type | undefined
    globalDocs(name: string): Docs | undefined
    moduleFor(specifier: string): ModuleExports | undefined
    resolveType(node: TypeNode): Type
    signaturesOf(type: Type): FunctionType[]
    /** A member as the type has it, one its metatable gives it included. */
    propertyOf(type: Type, name: string): ObjectProperty | undefined
    classSide(stmt: ClassLike, isStatic: boolean): Type
    isWritten(id: BindingId): boolean
    typeDocs(name: string): Docs | undefined
    typeNamed(name: string): NamedType | undefined
}

/** A type as this module names it, and where it got it. */
export interface NamedType {
    readonly origin: "own" | "import" | "library"
    readonly generic: boolean
    type(): Type | undefined
}

interface ImportedName { statement: ImportStatement; name: string }

type Node = BaseNode & Record<string, unknown>
const isNode = (value: unknown): value is Node => !!value && typeof value === "object"

/** Which of a module's names are documented, and with what. */
export class DocsIndex {
    private readonly own = new Map<BindingId, Docs>()
    private readonly imports = new Map<BindingId, ImportedName>()
    /** The declaration each documentation is of: what is in it is no use. */
    readonly owners = new Map<Docs, BaseNode>()

    constructor(private readonly context: DocsContext) {
        const visit = (value: unknown): void => {
            if (Array.isArray(value)) return value.forEach(visit)
            if (!isNode(value)) return
            this.read(value as unknown as Statement)
            for (const key of Object.keys(value)) if (key !== "line" && key !== "column" && key !== "docs") visit(value[key])
        }
        visit(context.program.body)
    }

    private read(node: Statement): void {
        const bind = (name: { name: string } & BaseNode, docs: Docs | undefined): void => {
            const id = docs && this.context.bindingIdByName(name.name, name)
            if (!docs || id === undefined) return
            this.own.set(id, docs)
            this.owners.set(docs, node)
        }
        const docs = (node as { docs?: Docs }).docs
        if (docs) this.owners.set(docs, ownerNode(node))
        if (node.type === "VariableDeclaration") {
            if (node.name.type === "IdentifierPattern") bind(node.name, docs)
        } else if (node.type === "FunctionDeclaration") {
            bind(node.name, node.signatures ? docsOfAll(node.signatures.map(s => s.docs)) ?? docs : docs)
            for (const signature of node.signatures ?? []) if (signature.docs) this.owners.set(signature.docs, node)
        } else if (node.type === "ClassDeclaration") {
            bind(node.name, docs)
        } else if (node.type === "ImportStatement") {
            const add = (local: Identifier | undefined, name: string): void => {
                const id = local && this.context.bindingIdByName(local.name, local)
                if (id !== undefined) this.imports.set(id, { statement: node, name })
            }
            add(node.defaultImport, "default")
            for (const s of node.specifiers) add(s.local, s.imported.name)
        }
    }

    importOf(id: BindingId): ImportedName | undefined {
        return this.imports.get(id)
    }

    /** What documents a name, wherever it was declared. */
    of(id: BindingId): Docs | undefined {
        const own = this.own.get(id)
        if (own) return own
        const imported = this.imports.get(id)
        if (imported) return this.context.moduleFor(imported.statement.source.value)?.docsOf?.(imported.name)
        const binding = this.context.scopes.bindings.get(id)
        return binding?.kind === "global" ? this.context.globalDocs(binding.name) : undefined
    }

    private readonly asking = new Set<string>()

    /** What documents a name this module exports. */
    ofExport(name: string): Docs | undefined {
        // `export *` between two modules asks this one again.
        if (this.asking.has(name)) return undefined
        this.asking.add(name)
        try {
            return this.findExport(name)
        } finally {
            this.asking.delete(name)
        }
    }

    private findExport(name: string): Docs | undefined {
        const { program, scopes } = this.context
        const stars: string[] = []
        for (const statement of program.body.statements) {
            if (statement.type === "ExportStatement") {
                const declared = statement.declaration.name
                if (!("name" in declared) || declared.name !== name) continue
                const id = this.context.bindingIdByName(name, declared)
                return id === undefined ? undefined : this.of(id)
            }
            if (statement.type === "ExportNamedStatement") {
                const found = statement.specifiers.find(s => s.exported.name === name)
                if (!found || statement.typeOnly) continue
                if (statement.source) return this.context.moduleFor(statement.source.value)?.docsOf?.(found.local.name)
                const id = scopes.bindingOf.get(found.local)
                return id === undefined ? undefined : this.of(id)
            }
            if (statement.type === "ExportDefaultStatement" && name === "default" && statement.declaration.type === "ClassDeclaration") {
                return statement.declaration.docs
            }
            if (statement.type === "ExportAllStatement") stars.push(statement.source.value)
        }
        if (name === "default") return undefined
        for (const specifier of stars) {
            const from = this.context.moduleFor(specifier)
            if (from?.values.has(name)) return from.docsOf?.(name)
        }
        return undefined
    }
}

/** A field of an object literal has no span: what it holds has one. */
function ownerNode(node: Statement): BaseNode {
    const field = node as unknown as DocumentedField
    return field.type === "TableFieldNamed" ? field.value : field.type === "TableFieldShorthand" ? field.name : node
}

/** Every problem the documentation has, and every use of what it deprecates. */
export function checkDocs(context: DocsContext, index: DocsIndex): TypeDiagnostic[] {
    const { scopes, program } = context
    const out: TypeDiagnostic[] = []

    // ---------------- what the tags say ----------------

    /** Whether something has a member of a name, for `@deprecated` on another
     *  of its members. */
    type Siblings = (name: string) => boolean
    const checked = new Set<Docs>()

    const documentedType = (node: Documented): Type | undefined => {
        switch (node.type) {
            case "VariableDeclaration": {
                const id = node.name.type === "IdentifierPattern" ? context.bindingIdByName(node.name.name, node.name) : undefined
                return id === undefined ? undefined : context.typeOfBinding(id)
            }
            case "ClassField":
                return node.typeAnnotation ? context.resolveType(node.typeAnnotation) : node.init && context.typeOf.get(node.init)
            case "TableTypeProperty":
            case "DeclareStatement":
                return context.resolveType(node.valueType)
            case "TypeAliasStatement":
                return context.typeNamed(node.name.name)?.type()
            case "TableFieldNamed":
                return context.typeOf.get(node.value)
            case "TableFieldShorthand":
                return context.typeOf.get(node.name)
            default:
                return undefined
        }
    }

    const checkTags = (node: Exclude<Documented, { type: "TableTypeIndexer" }>, name: string, siblings?: Siblings): void => {
        const docs = node.docs
        if (!docs || checked.has(docs)) return
        checked.add(docs)
        if ((docs.params.length || docs.returns) && writtenParams(node) === undefined) {
            const type = documentedType(node)
            if (type && type.kind !== "any" && type.kind !== "unknown") {
                const signatures = context.signaturesOf(type)
                const names = signatures.flatMap(s => s.params.map(p => p.name))
                // A parameter written without a name, or a rest one, whose
                // name a type does not keep, may be the one meant.
                const open = signatures.some(s => s.varargs) || names.includes(undefined)
                if (!open) {
                    checkFunctionTags(docs, signatures.length ? names as string[] : "none", name,
                        (at, message) => out.push({ node: at, message }))
                }
            }
        }
        const replacement = docs.deprecated?.replacement
        if (!replacement || (replacement.length === 1 && siblings?.(replacement[0].name))) return
        const isType = node.type === "TypeAliasStatement" || node.type === "ClassDeclaration" || node.type === "DeclareClassStatement"
        if (!isType || !context.typeNamed(replacement.map(n => n.name).join("."))) checkReplacement(replacement)
    }

    const checkReplacement = ([base, ...members]: readonly Identifier[]): void => {
        const id = scopes.docBindingOf.get(base)
        const binding = id === undefined ? undefined : scopes.bindings.get(id)
        const known = id !== undefined && binding && (binding.declarationNode || binding.isBuiltin)
        let type = known ? context.typeOfBinding(id) : context.globalType(base.name)
        if (!known && type === undefined) {
            if (context.knowsNames) out.push({ node: base, message: `Cannot find name '${base.name}'` })
            return
        }
        let read = base.name
        for (const member of members) {
            if (!type || type.kind === "any" || type.kind === "unknown") return
            const property: ObjectProperty | undefined = context.propertyOf(type, member.name)
            if (!property) {
                out.push({ node: member, message: `'${read}' has no member '${member.name}'` })
                return
            }
            type = property.type
            read += `.${member.name}`
        }
    }

    // ---------------- uses of what is deprecated ----------------

    const reported = new Set<BaseNode>()
    /** Names written as a key and a value at once: `{ name }`. */
    const shorthand = new Map<Identifier, "value" | "key">()
    const exported = new Set<Identifier>()

    const report = (node: Identifier, docs: Docs, replaceWith?: () => Replacement | undefined): void => {
        const owner = index.owners.get(docs)
        if (reported.has(node) || (owner && contains(owner, node))) return
        reported.add(node)
        const replacement = docs.deprecated!.replacement?.map(n => n.name).join(".")
        const found = replacement === undefined ? undefined : replaceWith?.()
        const diagnostic: TypeDiagnostic = {
            node,
            message: `'${node.name}' is deprecated${replacement === undefined ? "" : `; use '${replacement}' instead`}`,
            severity: "warning",
            deprecated: true,
        }
        if (found) {
            const written = shorthand.get(node)
            diagnostic.fix = {
                title: `Replace with '${found.text}'`,
                replace: written === "value" ? `${node.name}: ${found.text}` : written === "key" ? `${found.text}: ${node.name}` : found.text,
                ...(found.import ? { import: found.import } : {}),
            }
        }
        out.push(diagnostic)
    }

    const pathType = (type: Type | undefined, members: readonly Identifier[]): Type | undefined => {
        for (const member of members) type = type && context.propertyOf(type, member.name)?.type
        return type
    }

    /** What to write for the replacement where `use` is, when it can stand in
     *  for what is there: of a type that fits, and reached by its name. */
    const replaceName = (use: Identifier, id: BindingId, docs: Docs): Replacement | undefined => {
        const [base, ...members] = docs.deprecated!.replacement!
        const old = context.typeOfBinding(id)
        if (!old || context.isWritten(id)) return undefined
        const imported = index.importOf(id)
        const at = scopes.lookup(base.name, use)
        const there = at === undefined ? undefined : scopes.bindings.get(at)
        const write = (name: string): string => [name, ...members.map(m => m.name)].join(".")
        if (imported) {
            const specifier = imported.statement.source.value
            const from = context.moduleFor(specifier)
            if (from?.values.has(base.name)) {
                if (!fits(pathType(from.values.get(base.name), members), old)) return undefined
                for (const s of program.body.statements) {
                    if (s.type !== "ImportStatement" || s.isTypeOnly || s.source.value !== specifier) continue
                    const local = s.specifiers.find(x => x.imported.name === base.name)?.local
                    if (local && scopes.lookup(local.name, use) === context.bindingIdByName(local.name, local)) return { text: write(local.name) }
                }
                return there && (there.declarationNode || there.isBuiltin)
                    ? undefined
                    : { text: write(base.name), import: { name: base.name, from: specifier } }
            }
        } else {
            const target = scopes.docBindingOf.get(base)
            if (target !== undefined && scopes.bindings.get(target)!.kind !== "global") {
                return at === target && fits(pathType(context.typeOfBinding(target), members), old) ? { text: write(base.name) } : undefined
            }
        }
        // A library's own name, the same one wherever it is not shadowed.
        if (there && there.kind !== "global") return undefined
        return fits(pathType(context.globalType(base.name), members), old) ? { text: write(base.name) } : undefined
    }

    const replaceMember = (holder: Type, old: ObjectProperty, docs: Docs): Replacement | undefined => {
        const replacement = docs.deprecated!.replacement!
        const made = replacement.length === 1 ? context.propertyOf(holder, replacement[0].name) : undefined
        if (!made || made.private || made.abstract || (made.optional && !old.optional) || (made.readonly && !old.readonly)) return undefined
        return fits(made.type, old.type) ? { text: replacement[0].name } : undefined
    }

    /** Another type for a deprecated one: only what is the same type by
     *  another name can stand wherever a type is written. */
    const replaceType = (use: TypeReference, docs: Docs): Replacement | undefined => {
        const path = docs.deprecated!.replacement!.map(n => n.name).join(".")
        const name = typeName(use)
        const old = context.typeNamed(name)
        if (!old || old.generic || typeParams.includes(path)) return undefined
        const same = (made: Type | undefined): boolean => {
            const was = old.type()
            return made !== undefined && was !== undefined && fits(made, was) && fits(was, made)
        }
        const written = (text: string): Replacement | undefined => {
            const made = context.typeNamed(text)
            return made && !made.generic && same(made.type()) ? { text } : undefined
        }
        if (old.origin !== "import") return context.typeNamed(path)?.origin === old.origin ? written(path) : undefined
        if (use.namespace !== undefined) return written(`${use.namespace}.${path}`)
        for (const s of program.body.statements) {
            const imported = s.type === "ImportStatement" && s.specifiers.find(x => x.local.name === name)
            if (!imported) continue
            const from = s.source.value
            const made = context.moduleFor(from)?.types.get(path)
            if (!made || made.params.length || !same(made.type)) return undefined
            for (const other of program.body.statements) {
                const local = other.type === "ImportStatement" && other.source.value === from
                    ? other.specifiers.find(x => x.imported.name === path)?.local.name : undefined
                if (local !== undefined) return { text: local }
            }
            const taken = context.typeNamed(path) || [...scopes.bindings.values()].some(b => b.name === path && b.declarationNode)
            return taken ? undefined : { text: path, import: { name: path, from } }
        }
        return undefined
    }

    const readMember = (holder: Type | undefined, name: Identifier): void => {
        const property = holder && context.propertyOf(holder, name.name)
        const docs = property?.docs
        if (docs?.deprecated) report(name, docs, () => replaceMember(holder!, property!, docs))
    }

    /** The type parameters around what is being visited, which a type name
     *  means before it means an alias. */
    const typeParams: string[] = []
    const typesRead = new Set<TypeReference>()

    const visit = (value: unknown, parent?: Node): void => {
        if (Array.isArray(value)) {
            for (const item of value) visit(item, parent)
            return
        }
        if (!isNode(value)) return
        const depth = typeParams.length
        for (const p of [value.generics, value.typeParams].flat() as ({ name?: unknown } | undefined)[]) {
            if (typeof p?.name === "string") typeParams.push(p.name)
        }
        if (value.type === "MappedTypeNode") typeParams.push(value.parameter as string)
        const node = value as unknown as Statement | Expression | TypeNode | ObjectPattern | { type: "TableFieldShorthand"; name: Identifier }
        switch (node.type) {
            case "VariableDeclaration":
                if (node.name.type === "IdentifierPattern") checkTags(node, node.name.name)
                break
            case "DeclareStatement":
                checkTags(node, node.name)
                break
            case "FunctionDeclaration":
            case "FunctionDeclarationStatement": {
                const name = node.type === "FunctionDeclaration" ? node.name.name : node.target.base.name
                checkTags(node, name)
                for (const s of node.signatures ?? []) checkTags(s, name)
                break
            }
            case "TypeAliasStatement":
            case "DeclareClassStatement":
                checkTags(node, node.name.name)
                break
            case "TypeReference": {
                if (typesRead.has(node) || (node.namespace === undefined && typeParams.includes(node.base))) break
                typesRead.add(node)
                const name = typeName(node)
                const docs = context.typeDocs(name)
                if (!docs?.deprecated) break
                const column = { start: node.column.start, end: node.column.start + name.length }
                const written: Identifier = { type: "Identifier", name, line: { start: node.line.start, end: node.line.start }, column }
                report(written, docs, () => replaceType(node, docs))
                break
            }
            case "TableExpression": {
                const names = new Set((node as TableExpression).fields.flatMap(f => fieldName(f as DocumentedField) ?? []))
                for (const f of (node as TableExpression).fields) {
                    const name = fieldName(f as DocumentedField)
                    if (name !== undefined) checkTags(f as DocumentedField, name, other => names.has(other))
                }
                break
            }
            case "ClassDeclaration":
            case "ClassExpression":
                if (node.type === "ClassDeclaration") checkTags(node, node.name.name)
                for (const member of node.members as ClassMember[]) {
                    const isStatic = member.type !== "ClassConstructor" && member.isStatic
                    const has: Siblings = name => context.propertyOf(context.classSide(node, isStatic), name) !== undefined
                    const name = member.type === "ClassConstructor" ? "constructor" : member.name.name
                    checkTags(member, name, has)
                    if (member.type === "ClassMethod") for (const s of member.signatures ?? []) checkTags(s, name, has)
                }
                break
            case "TableTypeNode": {
                // An interface or a class has what it extends has, too.
                const named = parent && (parent.type === "DeclareClassStatement" || parent.interface) ? (parent.name as unknown as Identifier).name : undefined
                const whole = named === undefined ? undefined : context.aliases.get(named)
                const has: Siblings = name => node.properties.some(p => p.type === "TableTypeProperty" && p.name === name)
                    || (whole !== undefined && context.propertyOf(whole, name) !== undefined)
                for (const p of node.properties) if (p.type === "TableTypeProperty") checkTags(p, p.name, has)
                for (const s of node.callSignatures ?? []) checkTags(s, "this call signature", has)
                break
            }
            case "TableFieldShorthand":
                shorthand.set(node.name, "value")
                break
            case "ExportNamedStatement":
                for (const s of node.specifiers) exported.add(s.local)
                break
            case "ObjectPattern": {
                const holder = context.patternSourceType.get(node)
                for (const p of node.properties as ObjectPatternProperty[]) {
                    if (p.computed || p.key.type !== "Identifier") continue
                    if (p.shorthand) shorthand.set(p.key, "key")
                    readMember(holder, p.key)
                }
                break
            }
            case "MemberExpression":
                readMember(context.typeOf.get((node as MemberExpression).object), (node as MemberExpression).property)
                break
            case "MethodCallExpression":
                readMember(context.typeOf.get((node as MethodCallExpression).object), (node as MethodCallExpression).method)
                break
        }
        // An interface's members stand beside what it extends.
        const holder = value.type === "IntersectionTypeNode" ? parent : value
        for (const key of Object.keys(value)) {
            if (key !== "line" && key !== "column" && key !== "docs") visit(value[key], holder)
        }
        typeParams.length = depth
    }
    visit(program.body)

    for (const binding of scopes.bindings.values()) {
        if (!binding.references.length) continue
        const docs = index.of(binding.id)
        if (!docs?.deprecated) continue
        for (const use of binding.references) {
            if (!exported.has(use)) report(use, docs, () => replaceName(use, binding.id, docs))
        }
    }
    for (const [call, docs] of context.deprecatedCalls) {
        const callee = call.type === "CallExpression" ? call.callee : call
        const name = callee.type === "MemberExpression" ? callee.property
            : callee.type === "MethodCallExpression" ? callee.method
            : callee.type === "Identifier" ? callee : undefined
        if (name) report(name, docs)
    }
    return out
}

const typeName = (node: TypeReference): string => (node.namespace === undefined ? node.base : `${node.namespace}.${node.base}`)

function fieldName(field: DocumentedField): string | undefined {
    if (field.type === "TableFieldShorthand") return field.name.name
    if (field.type !== "TableFieldNamed" && field.type !== "TableFieldAccessor") return undefined
    return field.key.type === "Identifier" ? field.key.name : field.key.value
}

interface Replacement { text: string; import?: { name: string; from: string } }

/** Can a value of `made` go wherever one of `old` was read? What cannot be
 *  known to fit does not. */
function fits(made: Type | undefined, old: Type): boolean {
    const unknown = (t: Type): boolean => t.kind === "any" || t.kind === "unknown"
    if (!made || unknown(made) || unknown(old)) return false
    // `const OLD = 1` says its value, not that only `1` will do.
    return isAssignable(made, old.kind === "literal" ? widen(old) : old)
}

function contains(outer: BaseNode, inner: BaseNode): boolean {
    const from = inner.line.start - outer.line.start || inner.column.start - outer.column.start
    const to = outer.line.end - inner.line.end || outer.column.end - inner.column.end
    return from >= 0 && to >= 0
}
