/**
 * Projects: `tilua.config.json`, the type libraries it names, import paths,
 * and the declarations those libraries make for the project. Node-only (it reads files), and separate
 * from the parsing and analysis, which never touch the file system.
 */
export { nodeHost, type ProjectHost } from "./host"
export {
    CONFIG_FILE_NAMES, CONFIG_OPTIONS, findConfig, outputPathOf, loadConfig, stripJsonComments,
    type TiluaConfig, type OutputMode, type BuildType, type ConfigProblem, type ConfigLookup,
} from "./config"
export {
    resolveTypeLibraries, libraryModuleIndex, libraryPackageNames, libraryImportHints,
    type TypeLibraries, type LoweringModule, type DeclarationsModule, type LibraryOption, type LibraryOptionType, type LibraryModule,
} from "./libraries"
export type {
    LoweringPlugin, LuaSyntax, MethodCall, MethodLowering, GlobalCall, GlobalValue, ImportCall, ImportValue, CallLowering, CallSite, ArgumentInfo,
    PluginContext, EntryExports, EntryExportsLowering, FilesLayout, FilesAnswer, FilesOutput, FilesProblem,
} from "./lowering"
export { moduleCandidates, resolveModulePath, importExpressions, type ModuleOptions } from "./modules"
export {
    libraryDeclarations, type DeclarationsPlugin, type DeclarationsContext, type DeclarationsAnswer, type LibraryDeclarations,
} from "./declarations"
