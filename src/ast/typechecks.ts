/**
 * The checks a project can turn on and off in `tilua.config.json`, under
 * `"typechecks"`, by the names tsconfig has for them.
 *
 * A new check is a line in `TYPECHECK_DEFAULTS`: the config reader, the
 * analyzer's options and the compiler's config type all follow from it. (The
 * VS Code extension's JSON schema lists them by hand.) Each defaults to what
 * tilua did before it could be set, so that no project gets errors it did not
 * ask for, or loses ones it had.
 */
export const TYPECHECK_DEFAULTS = {
    /** A parameter that nothing gives a type is an error. */
    noImplicitAny: true,
    /** A class field that is still nil once the constructor is done, though
     *  its type does not admit nil, is an error. */
    strictPropertyInitialization: true,
    /** What a `catch` is handed is `unknown`, not `any`. */
    useUnknownInCatchVariables: true,
    /** Code that never runs is only dimmed in an editor, not an error. */
    allowUnreachableCode: true,
    /** What is read out of a list or a map by a key that may not be there —
     *  `xs[i]`, `map[name]`, `map.name` — may be nil. */
    noUncheckedIndexedAccess: false,
    /** A key only an index signature answers for is read as `map["name"]`:
     *  `map.name` is an error. */
    noPropertyAccessFromIndexSignature: false,
    /** A function that returns a value on one path has to on every path,
     *  though its type admits nil. */
    noImplicitReturns: false,
    /** A member that replaces one of the class it extends has to say
     *  `override`. */
    noImplicitOverride: false,
    /** A variable, function, class, import or type nothing uses is an error. */
    noUnusedLocals: false,
    /** A parameter nothing uses is an error. */
    noUnusedParameters: false,
}

export type TypeChecks = Readonly<typeof TYPECHECK_DEFAULTS>
