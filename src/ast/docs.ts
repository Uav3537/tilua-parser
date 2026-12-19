/** What a declaration's documentation tags say, and what they may say of it. */
import type { SourceComment } from "@lexer/lexer"
import type {
    ClassDeclaration, ClassMember, DeclareClassStatement, DeclareStatement, DocReturns, Docs, Expression, FunctionDeclaration, FunctionDeclarationStatement,
    FunctionParameter, FunctionSignature, FunctionTypeNode, TableField, TableTypeProperty, TypeAliasStatement, TypeNode, VariableDeclaration,
} from "./nodes"

/** A node documentation can be written above. */
export type Documented =
    | VariableDeclaration | FunctionDeclaration | FunctionDeclarationStatement | FunctionSignature
    | DeclareStatement | ClassMember | TableTypeProperty | FunctionTypeNode
    | ClassDeclaration | DeclareClassStatement | TypeAliasStatement | DocumentedField

/** A field of an object literal whose name is written. */
export type DocumentedField = Extract<TableField, { type: "TableFieldNamed" | "TableFieldShorthand" | "TableFieldAccessor" }>

/** A tag's text: a long comment loses the indentation all its lines share. */
export function docText(comment: SourceComment): string {
    const lines = comment.text.split(/\r?\n/)
    if (lines.length === 1) return comment.text.trim()
    const indentOf = (line: string): number => line.length - line.trimStart().length
    const filled = lines.filter(line => line.trim())
    // Text begun right after `--[[` says nothing of how the rest is indented.
    const measured = filled.length > 1 && filled[0] === lines[0] && indentOf(lines[0]) === 0 ? filled.slice(1) : filled
    const shared = Math.min(...measured.map(indentOf))
    return lines.map(line => line.slice(Math.min(shared, indentOf(line))).trimEnd()).join("\n").trim()
}

const namesOf = (params: readonly (FunctionParameter | { name?: string })[]): string[] =>
    params.flatMap(p => (p.name && !("pattern" in p && p.pattern) && !("implicit" in p && p.implicit) ? [p.name] : []))

function functionType(node: TypeNode | undefined): FunctionTypeNode | undefined {
    while (node?.type === "ParenthesizedTypeNode") node = node.typeAnnotation
    return node?.type === "FunctionTypeNode" ? node : undefined
}

function functionValue(node: Expression | undefined): readonly FunctionParameter[] | undefined {
    while (node?.type === "ParenthesizedExpression") node = node.expression
    return node?.type === "FunctionExpression" ? node.func.params : undefined
}

/** The parameters `@param` may name: `"none"` where what is documented is
 *  surely no function, `undefined` where only its type can say. */
export function writtenParams(node: Documented): string[] | "none" | undefined {
    switch (node.type) {
        case "FunctionDeclaration":
        case "FunctionDeclarationStatement":
        case "ClassMethod":
        case "ClassConstructor":
            return namesOf(node.func.params)
        case "FunctionSignature":
        case "FunctionTypeNode":
            return namesOf(node.params)
        case "ClassAccessor":
        case "ClassDeclaration":
        case "DeclareClassStatement":
        case "TableFieldAccessor":
            return "none"
        case "TypeAliasStatement": {
            if (node.interface) return "none"
            const type = functionType(node.definition)
            if (type) return namesOf(type.params)
            return node.definition.type === "TableTypeNode" && !node.definition.callSignatures?.length ? "none" : undefined
        }
        case "TableFieldNamed": {
            const value = functionValue(node.value)
            return value && namesOf(value)
        }
        case "TableFieldShorthand":
            return undefined
        case "ClassField":
        case "VariableDeclaration": {
            const annotation = node.type === "ClassField" ? node.typeAnnotation
                : node.name.type === "IdentifierPattern" ? node.name.typeAnnotation : undefined
            const type = functionType(annotation)
            const value = functionValue(node.init)
            if (!type && (annotation || !value)) return undefined
            return [...namesOf(type?.params ?? []), ...namesOf(value ?? [])]
        }
        case "TableTypeProperty": {
            if (node.accessor) return "none"
            const type = functionType(node.valueType)
            return type && namesOf(node.method ? type.params.slice(1) : type.params)
        }
        case "DeclareStatement": {
            const type = functionType(node.valueType)
            return type && namesOf(type.params)
        }
        case "TableTypeIndexer":
            return "none"
    }
}

/** What is wrong with the tags that describe a function's own parts, given
 *  the parameters it has. `report` is told what each is about. */
export function checkFunctionTags(
    docs: Docs, params: readonly string[] | "none", name: string,
    report: (at: Docs["params"][number]["name"] | Docs["params"][number] | DocReturns, message: string) => void,
): void {
    if (params === "none") {
        for (const param of docs.params) report(param, "'@param' can only describe a function")
        if (docs.returns) report(docs.returns, "'@returns' can only describe a function")
        return
    }
    for (const param of docs.params) {
        if (!params.includes(param.name.name)) report(param.name, `'${name}' has no parameter named '${param.name.name}'`)
    }
}

/** What a name declared several times is said to be: the first text there is,
 *  and deprecated only when every declaration is. */
export function docsOfAll(all: readonly (Docs | undefined)[]): Docs | undefined {
    const first = all.find(docs => docs !== undefined)
    if (!first || all.length === 1 || !first.deprecated && all.every(docs => !docs?.deprecated)) return first
    const deprecated = all.every(docs => docs?.deprecated) ? first.deprecated : undefined
    return { ...first, deprecated }
}
