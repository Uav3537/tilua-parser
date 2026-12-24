import { parse, parseTokens, parseExpressionFromSource, parseWithRecovery, ParseError } from '@ast/builders'
export type { RecoverResult, ParserOptions } from '@ast/builders'
import { tokenize, LexError } from '@lexer/lexer'
export type { SourceComment, TokenizeOptions } from '@lexer/lexer'

// Re-export every AST/token type so consumers can `import type { ... } from "@tilua/parser"`.
export * from '@lexer/token'
export * from '@ast/nodes'
import { analyzeScopes, getBinding, isGlobal, isUnassignedGlobal, LANGUAGE_GLOBALS } from '@ast/analyzeScopes'
export type { ScopeAnalysis, ScopeDiagnostic, Binding, BindingId, BindingKind } from '@ast/analyzeScopes'
export { unusedNames, type UnusedName } from '@ast/unusedNames'
import { analyzeTypes, analyzeModule, moduleValue } from '@ast/analyzeTypes'
import { classesOf, exportsFingerprint } from '@ast/exportsFingerprint'
export type { TypeAnalysis, AnalyzeTypesOptions, TypeDiagnostic, ModuleExports, ExportedType, TypedModule } from '@ast/analyzeTypes'
export { TYPECHECK_DEFAULTS, type TypeChecks } from '@ast/typechecks'
export * from '@ast/typeModel'
// The language's own utility types (`Partial`, `ReturnType`, ...) are built
// in; see `PRELUDE_SOURCE`. So is Lua's standard library — `print`, `pairs`,
// `string` — as JavaScript's is in TypeScript; see `STANDARD_LIBRARY_SOURCE`.
// A project names the type libraries it wants on top of it in
// `tilua.config.json` (`"types": ["roblox"]`), and the project functions find
// and load them. See `findConfig` and `resolveTypeLibraries`.
export { PRELUDE_SOURCE } from '@ast/prelude'
export { STANDARD_LIBRARY_SOURCE, standardLibrary, standardGlobals } from '@ast/standardLibrary'
export {
    readDirectives, directivesOf, applyDirectives, UNUSED_EXPECT_ERROR, UNUSED_EXPECT_WARNING,
    type Directive, type DirectiveKind, type Directives, type DirectiveOutcome,
} from '@ast/directives'
export { writtenParams, type Documented } from '@ast/docs'
export * from './project'
export { isModuleLibrary, libraryGlobals, libraryExportedValues, libraryExportedTypes, libraryTypeNames } from '@ast/libraryModules'
// Writing Luau as text, and the questions a lowering plugin asks of a type —
// shared by the compiler, the plugins and anything else that emits Luau.
export { LUAU_KEYWORDS, isIdentifier, isLuauName, escapeLuauString, luauString } from './luau'
export { withoutNil, isFunctionType, isInstanceOf, hasMembers, returnsTuple } from './loweringHelpers'

// This package is the tilua *front end* only: source -> tilua AST (+ scope
// analysis). Emitting Luau is the downstream compiler's job — it lowers the
// tilua AST to a plain Luau AST and runs its own Luau printer (which lives in
// a separate project). There is deliberately no printer here.
export {
    tokenize, LexError,
    parse, parseTokens, parseExpressionFromSource, parseWithRecovery, ParseError,
    analyzeScopes, getBinding, isGlobal, isUnassignedGlobal, LANGUAGE_GLOBALS,
    analyzeTypes, analyzeModule, moduleValue, classesOf, exportsFingerprint,
}

export const tilua = {
    tokenize,
    parseTokens,
    parse,
    parseExpressionFromSource,
    parseWithRecovery,
    analyzeScopes,
    getBinding,
    isGlobal,
    isUnassignedGlobal,
    analyzeTypes,
} as const

export default tilua
