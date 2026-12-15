export {generateEdgesModule, type CodegenOptions} from "./relations/codegen.ts";
export {edgeJson, isStrictTable, relgen, versionTagInRange, type Edge, type EdgeJson, type EdgeOrigin, type EdgeTarget, type Proposal, type RelgenOptions, type RelgenResult} from "./relations/relgen.ts";
export {jsName, migrationBase, migrationInfo, readSchema, type AlgebraicType, type Leaf, type ModuleSchema, type PathStep, type SchemaModel, type TableInfo} from "./relations/schema.ts";
export {
    globMatch, ignored, isIgnored, isPoly, isRef, poly, ref,
    type EdgeOptions, type Ignored, type PolyTarget, type RefTarget, type RelationSpec, type Role, type TableTarget, type TargetSpec,
} from "./relations/spec.ts";
export {default as spec} from "./relations.spec.ts";
export {proposeFromValues, valuesAt, type ValueProposal, type ValueProposalOptions} from "./relations/values.ts";
