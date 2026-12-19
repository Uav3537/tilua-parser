import { parse } from "./builders"
import type { Docs, Program } from "./nodes"

/**
 * The types that belong to the language itself, available in every file with
 * or without a type library — as TypeScript's `Partial` and `ReturnType` are.
 *
 * They are written in tilua on top of `keyof`, `T[K]`, conditional types with
 * `infer`, mapped types and `Exclude`; the analyzer knows none of these
 * names but `Exclude`. A type library or the file itself may declare one of them again, and
 * that declaration wins.
 *
 * What a runtime provides — `print`, `string`, `game` — is not here: that is a
 * type library's job (`@tilua-types/lua`, `@tilua-types/roblox`).
 *
 * Strings, arrays and tables are the language's own, so the metatables they
 * answer to are declared here too — `declare metatable`, in tilua, the way a
 * library declares one. A string's is Lua's (`upper`, `sub`) with tilua's
 * answers where Lua's are several values (`find` is an array); the rest —
 * `names:filter(f)`, `text:trim()`, `point:keys()` — no Lua value really
 * has, and the compiler lowers each call to a function of its own runtime.
 * A library adds to any of them by declaring the same target again.
 *
 * The analyzer supplies only what no type can compute: `ObjectKeys<T>`,
 * `ObjectValues<T>` and `ObjectEntries<T>`, an object's members as tuples in
 * the order they were written.
 */
export const PRELUDE_SOURCE = `
-- In Luau only \`nil\` and \`false\` are falsy: \`0\` and \`""\` are truthy.
-- These are what truthiness narrowing computes, made available to write down.
@desc --The values a condition takes as false: \`nil\` and \`false\`. \`0\` and \`""\` are truthy.
type Falsy = nil | false
@desc --\`T\` without \`nil\` and \`false\`: what is left of it after \`if (value)\`.
type Truthy<T> = Exclude<T, Falsy>

-- \`Exclude<T, U>\` is the analyzer's own: what of \`T\` is not a \`U\`. Over a
-- union it drops the members it takes whole; over \`unknown\`, \`any\`, a
-- primitive or an unresolved parameter it is kept — \`Exclude<string, "a">\` is
-- a string that is not \`"a"\` — unlike TypeScript's.
@desc --The members of the union \`T\` that are assignable to \`U\`: \`Extract<"a" | 1, string>\` is \`"a"\`.
type Extract<T, U> = T extends U ? T : never
@desc --\`T\` without \`nil\`.
type NonNullable<T> = Exclude<T, nil>

@desc --What the function type \`T\` returns: \`ReturnType<typeof f>\`.
type ReturnType<T> = T extends (...args: unknown[]) => infer R ? R : never
@desc --The parameter types of the function type \`T\`, as a tuple: \`Parameters<(a: string, b: number) => nil>\` is \`[a: string, b: number]\`.
type Parameters<T> = T extends (...args: infer P) => unknown ? P : never

@desc --\`T\` with every member optional.
type Partial<T> = { [K in keyof T]?: T[K] }
@desc --\`T\` with no member optional.
type Required<T> = { [K in keyof T]-?: T[K] }
@desc --\`T\` with every member \`readonly\`.
type Readonly<T> = { readonly [K in keyof T]: T[K] }
@desc --\`T\` with no member \`readonly\`.
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

-- A class table builds with \`new\`: \`InstanceType<typeof Dog>\` is a \`Dog\`.
@desc --What the class \`T\` builds: \`InstanceType<typeof Dog>\` is \`Dog\`.
type InstanceType<T> = T extends { new: (...args: any[]) => infer R } ? R : never
@desc --The parameter types of the constructor of the class \`T\`, as a tuple: \`ConstructorParameters<typeof Dog>\`.
type ConstructorParameters<T> = T extends { new: (...args: infer P) => any } ? P : never

-- A list's positions, values and \`[position, value]\` pairs, each a new list:
-- a tuple's place by place, an array's as arrays.
@desc --The positions of the list \`L\`, as a new list: what \`keys\` of an array answers.
type ListKeys<L> = { -readonly [K in keyof L]: K }
@desc --A list as long as \`L\` whose every element is a \`U\`: what \`map\` answers.
type MappedList<L, U> = { -readonly [K in keyof L]: U }
@desc --The elements of the list \`L\`, as a new list: what \`values\` of an array answers.
type ListValues<L> = { -readonly [K in keyof L]: L[K] }
@desc --The \`[position, value]\` pairs of the list \`L\`, as a new list: what \`entries\` of an array answers.
type ListEntries<L> = { -readonly [K in keyof L]: [K, L[K]] }

-- The object a list of \`[key, value]\` pairs makes: each pair's key holding
-- that pair's value. The pairs of a list of any length may each be missing.
@desc --The object a list of \`[key, value]\` pairs makes, with every key there. \`FromEntries\` also allows for a list of unknown length.
type EntriesObject<L> = {
    [E in L[number] as E extends readonly [infer K, unknown] ? K : never]: E extends readonly [unknown, infer V] ? V : never
}
@desc --The object a list of \`[key, value]\` pairs makes: what \`fromEntries\` answers. The members are optional when the length of the list is not known.
type FromEntries<L> = L extends readonly unknown[]
    ? number extends L["length"] ? Partial<EntriesObject<L>> : EntriesObject<L>
    : never

-- \`Pick\` takes only keys \`T\` has: \`Pick<User, "typo">\` is an error. \`Omit\`
-- takes any, as TypeScript's does.
@desc --\`T\` with only the members named in \`K\`, each of which \`T\` must have: \`Pick<User, "id" | "name">\`.
type Pick<T, K extends keyof T> = { [P in K]: T[P] }
@desc --\`T\` without the members named in \`K\`: \`Omit<User, "password">\`.
type Omit<T, K> = Pick<T, Exclude<keyof T, K>>
@desc --An object whose keys are \`K\` and whose values are \`V\`: \`Record<string, number>\`.
type Record<K, V> = { [P in K]: V }

-- ============================================================
-- The metatables of the language's own values
-- ============================================================

-- A string's methods. The first group is Lua's string library, which a
-- string really answers to; where Lua answers several values, tilua answers
-- one, as the global functions do (\`find\` is an array, \`gsub\` the new
-- string). The second group is written the way JavaScript writes it.
--
-- Positions are Lua's: \`sub\` and \`slice\` count from 1, and \`indexOf\` is
-- \`nil\` when the text is not there.
declare metatable string: {
    __index: {
        @desc --A copy with every letter in upper case.
        upper: (self: string) => string,
        @desc --A copy with every letter in lower case.
        lower: (self: string) => string,
        @desc --How many bytes the string has. A character outside ASCII takes more than one.
        len: (self: string) => number,
        @desc --The part from position \`i\` to \`j\`, both included. Positions count from 1, and back from the end when negative.
        @param j --The last position. The end of the string when left out
        sub: (self: string, i: number, j?: number) => string,
        @desc --The string repeated \`n\` times.
        @param separator --Goes between each two
        rep: (self: string, n: number, separator?: string) => string,
        @desc --A copy with its bytes in the opposite order.
        reverse: (self: string) => string,
        @desc --Fills in the string's \`%\` placeholders with \`args\`: \`("%s has %d"):format(name, count)\`.
        format: (self: string, ...args: unknown[]) => string,
        @desc --The byte at position \`i\`, the first when left out. Given \`j\` too, an array of the bytes from \`i\` to \`j\`.
        byte: ((self: string, i?: number) => number) & ((self: string, i: number, j: number) => number[]),
        @desc --Where the first match of \`pattern\` is and what it captured, or \`nil\` when there is none.
        @param pattern --A Lua pattern
        @param init --The position to search from. 1 when left out
        @param plain --Takes \`pattern\` as plain text
        find: (self: string, pattern: string, init?: number, plain?: boolean) => { first: number, last: number, captures: string[] } | nil,
        @desc --What the first match of \`pattern\` captured, as an array, or \`nil\` when there is none. A pattern that captures nothing gives the whole match.
        @param pattern --A Lua pattern
        @param init --The position to search from. 1 when left out
        match: (self: string, pattern: string, init?: number) => [...string[]] | nil,
        @desc --An iterator over every match of \`pattern\`. Each step gives what that match captured, as an array.
        @param pattern --A Lua pattern
        gmatch: (self: string, pattern: string) => () => [string, ...string[]] | nil,
        @desc --A copy with the matches of \`pattern\` replaced.
        @param pattern --A Lua pattern. \`replaceAll\` takes plain text
        @param replacement --A string, a table to look each match up in, or a function given each match
        @param n --The most matches to replace. All of them when left out
        gsub: (self: string, pattern: string, replacement: unknown, n?: number) => string,

        @desc --A copy without the whitespace at either end.
        trim: (self: string) => string,
        @desc --A copy without the whitespace at the start.
        trimStart: (self: string) => string,
        @desc --A copy without the whitespace at the end.
        trimEnd: (self: string) => string,
        @desc --Whether the string begins with \`text\`.
        startsWith: (self: string, text: string) => boolean,
        @desc --Whether the string ends with \`text\`.
        endsWith: (self: string, text: string) => boolean,
        @desc --Whether \`text\` is anywhere in the string. \`text\` is plain text, not a pattern.
        includes: (self: string, text: string) => boolean,
        @desc --The position of the first \`text\`, counting from 1, or \`nil\` when it is not there. \`text\` is plain text, not a pattern.
        @param start --The position to search from. 1 when left out
        indexOf: (self: string, text: string, start?: number) => number | nil,
        @desc --The one character at \`index\`, counting from 1, and back from the end when negative. \`""\` past either end.
        charAt: (self: string, index: number) => string,
        @desc --The part from position \`start\` to \`stop\`, both included. Positions count from 1, and back from the end when negative.
        @param start --The first position. 1 when left out
        @param stop --The last position. The end of the string when left out
        slice: (self: string, start?: number, stop?: number) => string,
        @desc --A copy with the first \`text\` replaced. \`text\` is plain text, not a pattern.
        replace: (self: string, text: string, replacement: string) => string,
        @desc --A copy with every \`text\` replaced. \`text\` is plain text, not a pattern.
        replaceAll: (self: string, text: string, replacement: string) => string,
        @desc --A copy made \`length\` long by repeating \`padding\` in front. One already that long is left as it is.
        @param padding --A space when left out
        padStart: (self: string, length: number, padding?: string) => string,
        @desc --A copy made \`length\` long by repeating \`padding\` after it. One already that long is left as it is.
        @param padding --A space when left out
        padEnd: (self: string, length: number, padding?: string) => string,
    },
}

-- An array's methods. Lua gives an array no metatable: the compiler lowers
-- each call to a plain function, so they work on any array, one a Lua
-- library made included.
--
-- Indices are Lua's: the first element is 1, and \`indexOf\` / \`findIndex\`
-- answer \`nil\` rather than JavaScript's -1. \`sort\` takes Lua's comparator
-- (true when \`a\` comes first). \`push\`, \`pop\`, \`shift\`, \`unshift\`,
-- \`sort\`, \`reverse\`, \`fill\` and \`splice\` change the array; everything else returns a new one.
-- The ones that only read take a \`readonly T[]\` too — \`as const\` lists, and
-- what a function promised not to change — as TypeScript's \`ReadonlyArray\`.
-- A \`filter\` whose test is a guard — \`v is S\`, or \`v => v ~= nil\` —
-- answers an array of what it let through.
declare metatable<T> T[]: {
    __index: {
        -- A callback is handed the array too, as JavaScript's are.
        @desc --The first element that passes \`test\`, or \`nil\` when none does.
        find: (<S extends T>(self: readonly T[], test: (value: T, index: number, array: readonly T[]) => implies value is S) => S | nil)
            & ((self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => T | nil),
        @desc --The position of the first element that passes \`test\`, counting from 1, or \`nil\` when none does.
        findIndex: (self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => number | nil,
        @desc --The last element that passes \`test\`, or \`nil\` when none does.
        findLast: (<S extends T>(self: readonly T[], test: (value: T, index: number, array: readonly T[]) => implies value is S) => S | nil)
            & ((self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => T | nil),
        @desc --The position of the last element that passes \`test\`, counting from 1, or \`nil\` when none does.
        findLastIndex: (self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => number | nil,
        @desc --A new array of the elements that pass \`test\`. A \`test\` that is a type guard narrows their type.
        filter: (<S extends T>(self: readonly T[], test: (value: T, index: number, array: readonly T[]) => implies value is S) => S[])
            & ((self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => T[]),
        -- A tuple maps to a tuple as long: \`[1, 2]:map(f)\` is \`[U, U]\`. A
        -- callback written in the call is read for each element, which no type
        -- can say: \`["a", "b"]:map(v => [v, 1])\` of literals is
        -- \`[["a", number], ["b", number]]\`. The analyzer supplies that.
        @desc --A new array of what \`transform\` returns for each element.
        map: <U, L extends readonly T[]>(self: L, transform: (value: T, index: number, array: readonly T[]) => U) => MappedList<L, U>,
        -- What \`visit\` answers is thrown away, so it may answer anything:
        -- \`xs:forEach(x => out:push(x))\`, as TypeScript's \`void\` allows.
        @desc --Calls \`visit\` with each element, in order.
        forEach: (self: readonly T[], visit: (value: T, index: number, array: readonly T[]) => unknown) => void,
        @desc --Whether any element passes \`test\`. \`false\` for an empty array.
        some: (self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => boolean,
        -- Every one passing a guard says what the array holds.
        @desc --Whether every element passes \`test\`. \`true\` for an empty array. A \`test\` that is a type guard narrows the array.
        every: (<S extends T>(self: T[], test: (value: T, index: number, array: readonly T[]) => implies value is S) => implies self is S[])
            & (<S extends T>(self: readonly T[], test: (value: T, index: number, array: readonly T[]) => implies value is S) => implies self is readonly S[])
            & ((self: readonly T[], test: (value: T, index: number, array: readonly T[]) => boolean) => boolean),
        @desc --Combines the elements into one value, from first to last: \`step\` is given the total so far and the next element, and returns the new total.
        @param step --Returns the new total
        @param initial --The total to start with. When left out it is the first element, and an empty array is an error
        reduce: ((self: readonly T[], step: (total: T, value: T, index: number, array: readonly T[]) => T) => T)
            & (<U>(self: readonly T[], step: (total: U, value: T, index: number, array: readonly T[]) => U, initial: U) => U),
        @desc --Combines the elements into one value, from last to first: \`step\` is given the total so far and the next element, and returns the new total.
        @param step --Returns the new total
        @param initial --The total to start with. When left out it is the last element, and an empty array is an error
        reduceRight: ((self: readonly T[], step: (total: T, value: T, index: number, array: readonly T[]) => T) => T)
            & (<U>(self: readonly T[], step: (total: U, value: T, index: number, array: readonly T[]) => U, initial: U) => U),
        -- Asking is not adding: any value may be looked for, and finding it
        -- says it is one of the array's — \`if (names:includes(s))\` narrows \`s\`.
        -- Not finding it says nothing: \`s\` may still be a string not listed.
        @desc --Whether \`value\` is one of the elements. Finding it narrows the type of \`value\`.
        includes: (self: readonly T[], value: unknown) => implies value is T,
        @desc --The position of the first element equal to \`value\`, counting from 1, or \`nil\` when there is none.
        @param start --The position to search from. 1 when left out
        indexOf: (self: readonly T[], value: unknown, start?: number) => number | nil,
        @desc --The position of the last element equal to \`value\`, counting from 1, or \`nil\` when there is none.
        @param start --The position to search back from. The last when left out
        lastIndexOf: (self: readonly T[], value: unknown, start?: number) => number | nil,
        @desc --The element at \`index\`, counting from 1, and back from the last when negative. \`nil\` past either end.
        at: (self: readonly T[], index: number) => T | nil,
        @desc --The elements as one string, each turned into text with \`tostring\`.
        @param separator --Goes between each two. \`","\` when left out
        join: (self: readonly T[], separator?: string) => string,
        @desc --A new array of these elements followed by those of each of \`others\`.
        concat: <U>(self: readonly T[], ...others: (readonly U[])[]) => (T | U)[],
        @desc --A new array of the elements from position \`start\` to \`stop\`, both included. Positions count from 1, and back from the last when negative.
        @param start --The first position. 1 when left out
        @param stop --The last position. The end of the array when left out
        slice: (self: readonly T[], start?: number, stop?: number) => T[],
        -- One level: \`[[1], [2, 3]]:flat()\` is a \`number[]\`.
        @desc --A new array with each element that is itself an array replaced by its elements, one level deep.
        flat: (self: readonly T[]) => (T extends readonly (infer E)[] ? E : T)[],
        @desc --A new array of what \`transform\` returns for each element, with each array it returns replaced by its elements: \`map\`, then \`flat\`.
        flatMap: <U>(self: readonly T[], transform: (value: T, index: number, array: readonly T[]) => U) => (U extends readonly (infer E)[] ? E : U)[],
        -- JavaScript's, as arrays rather than iterators: \`for (const [i, v] of
        -- xs:entries())\` walks positions and values, counting from 1. Unlike
        -- JavaScript's they say all that is known: of a tuple, its positions
        -- and what each holds — \`["a", 1] as const\` has keys \`[1, 2]\` and
        -- entries \`[[1, "a"], [2, 1]]\`; of an array, \`number[]\`, \`T[]\`
        -- and \`[number, T][]\`.
        @desc --A new array of the positions, counting from 1.
        keys: <L extends readonly T[]>(self: L) => ListKeys<L>,
        @desc --A new array of the elements.
        values: <L extends readonly T[]>(self: L) => ListValues<L>,
        @desc --A new array of \`[position, value]\` pairs, counting from 1: \`for (const [i, v] of xs:entries())\`.
        entries: <L extends readonly T[]>(self: L) => ListEntries<L>,
        -- JavaScript's \`Object.fromEntries\`, as a method of the list it takes:
        -- \`[["a", 1], ["b", 2]]:fromEntries()\` is \`{ a: 1, b: 2 }\`. A tuple's
        -- entries are each there; an array's may be or not, so its keys are
        -- optional — and a key that is a plain \`string\` makes an indexer.
        @desc --The object these \`[key, value]\` pairs make. Of two pairs with the same key the later one counts.
        fromEntries: <L extends readonly (readonly [unknown, unknown])[]>(self: L) => FromEntries<L>,
        @desc --Puts the elements in the opposite order. Changes this array and returns it; \`toReversed\` makes a new one.
        reverse: (self: T[]) => T[],
        @desc --Sorts the elements. Changes this array and returns it; \`toSorted\` makes a new one.
        @param compare --Whether \`a\` goes before \`b\`. Compares with \`<\` when left out
        sort: (self: T[], compare?: (a: T, b: T) => boolean) => T[],
        @desc --A new array of the elements in the opposite order.
        toReversed: (self: readonly T[]) => T[],
        @desc --A new array of the elements, sorted.
        @param compare --Whether \`a\` goes before \`b\`. Compares with \`<\` when left out
        toSorted: (self: readonly T[], compare?: (a: T, b: T) => boolean) => T[],
        @desc --Sets the elements from position \`start\` to \`stop\`, both included, to \`value\`. Changes this array and returns it.
        @param start --The first position. 1 when left out
        @param stop --The last position. The end of the array when left out
        fill: (self: T[], value: T, start?: number, stop?: number) => T[],
        @desc --Takes out \`count\` elements from position \`start\` on and puts \`items\` in their place. Changes this array and returns what it took out.
        @param start --Counts from 1, and back from the last when negative
        @param count --All the rest when left out
        splice: (self: T[], start: number, count?: number, ...items: T[]) => T[],
        @desc --Adds \`args\` to the end. Changes this array and returns its new length.
        push: (self: T[], ...args: T[]) => number,
        @desc --Takes out the last element and returns it, or \`nil\` when the array is empty. Changes this array.
        pop: (self: T[]) => T | nil,
        @desc --Takes out the first element and returns it, or \`nil\` when the array is empty. Changes this array.
        shift: (self: T[]) => T | nil,
        @desc --Adds \`args\` to the start. Changes this array and returns its new length.
        unshift: (self: T[], ...args: T[]) => number,
    },
}

-- A table's methods. Unlike JavaScript's \`Object.keys\`, they answer a
-- tuple, in the order the table's type wrote its members:
--
--     const point = { x: 1, y: "up" }
--     point:keys()     -- ["x", "y"]
--     point:values()   -- [number, string]
--     point:entries()  -- [["x", number], ["y", string]]
--
-- A Lua table has no order of its own, so the compiler hands its runtime the
-- keys as the type lists them. An optional member keeps its place, holding
-- \`nil\` when it is missing; an indexer's keys follow the named ones. A
-- member of the table's own with one of these names is what a call reaches,
-- and a class instance, which has a metatable of its own, has none of them.
--
-- The rest are JavaScript's \`Object\` functions, written as methods of the
-- table they take first:
--
--     point:hasOwn("x")           -- Object.hasOwn(point, "x")
--     point:assign({ z: 3 })      -- Object.assign(point, { z: 3 })
--     point:freeze()              -- Object.freeze(point)
--
-- \`hasOwn\` asks the table itself, not what its metatable's \`__index\`
-- lends it. \`assign\` copies each source's members onto the table, later ones
-- over earlier ones, skipping a \`nil\` source, and answers the table. \`freeze\`
-- is Luau's \`table.freeze\`; under Lua 5.1, which cannot freeze a table, the
-- table is answered as it is and \`isFrozen\` is false.
declare metatable<T extends {}> T: {
    __index: {
        @desc --The table's keys, in the order its type lists them.
        keys: (self: T) => ObjectKeys<T>,
        @desc --The table's values, in the order its type lists them. A missing optional member is \`nil\` in its place.
        values: (self: T) => ObjectValues<T>,
        @desc --The table's \`[key, value]\` pairs, in the order its type lists them.
        entries: (self: T) => ObjectEntries<T>,

        @desc --Whether the table itself has \`key\`. What its metatable's \`__index\` would answer does not count.
        hasOwn: (self: T, key: unknown) => boolean,
        @desc --Whether the table itself has \`key\`, as \`hasOwn\` answers.
        hasOwnProperty: (self: T, key: unknown) => boolean,
        @desc --Copies the members of each source onto this table, later ones over earlier ones. A \`nil\` source is skipped. Changes this table and returns it.
        assign: (<U>(self: T, source: U) => T & U)
            & (<U, V>(self: T, a: U, b: V) => T & U & V)
            & (<U, V, W>(self: T, a: U, b: V, c: W) => T & U & V & W)
            -- Generic like the rest: a plain signature would be tried first.
            & (<S extends {}>(self: T, ...sources: (S | nil)[]) => T),
        @desc --Makes the table read-only and returns it. Lua 5.1 cannot, and returns it as it is.
        freeze: (self: T) => Readonly<T>,
        @desc --Whether the table is frozen. Always \`false\` in Lua 5.1.
        isFrozen: (self: T) => boolean,
    },
}
`

/** The types only the analyzer can work out, which have no declaration above
 *  to be documented at. */
const INTRINSIC_DESCRIPTIONS: ReadonlyMap<string, string> = new Map(Object.entries({
    Exclude: "`T` without what is a `U`: `Exclude<\"a\" | \"b\", \"a\">` is `\"b\"`. Unlike TypeScript's, it also holds for a type that is no union: `Exclude<string, \"a\">` is any string but `\"a\"`.",
    NoInfer: "`T`, except that a call does not infer `T` from an argument written here.",
    ClassName: "The name the class `T` was declared with by `declare class`, as a string literal. `never` for any other type.",
    Uppercase: "The string literal `T` in upper case: `Uppercase<\"ab\">` is `\"AB\"`.",
    Lowercase: "The string literal `T` in lower case: `Lowercase<\"AB\">` is `\"ab\"`.",
    Capitalize: "The string literal `T` with its first letter in upper case: `Capitalize<\"ab\">` is `\"Ab\"`.",
    Uncapitalize: "The string literal `T` with its first letter in lower case: `Uncapitalize<\"AB\">` is `\"aB\"`.",
    ObjectKeys: "The keys of the object `T`, as a tuple in the order they were written: `ObjectKeys<{ a: number, b: string }>` is `[\"a\", \"b\"]`.",
    ObjectValues: "The value types of the object `T`, as a tuple in the order they were written: `ObjectValues<{ a: number, b: string }>` is `[number, string]`.",
    ObjectEntries: "The `[key, value]` pairs of the object `T`, as a tuple in the order they were written: `ObjectEntries<{ a: number }>` is `[[\"a\", number]]`.",
}))

export function intrinsicDocs(name: string): Docs | undefined {
    const description = INTRINSIC_DESCRIPTIONS.get(name)
    return description === undefined ? undefined
        : { type: "Docs", params: [], description, line: { start: 1, end: 1 }, column: { start: 1, end: 1 } }
}

let prelude: Program | undefined

/** The prelude, parsed once. */
export function preludeProgram(): Program {
    return (prelude ??= parse(PRELUDE_SOURCE))
}
