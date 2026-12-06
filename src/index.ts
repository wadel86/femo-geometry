// @femo/geometry — parametric B-Rep builders for design-by-rule assemblies.
//
// Kernel-agnostic: import a kernel implementation separately (`@femo/geometry/brepjs`), so that
// the multi-megabyte WASM binary is only ever loaded where it is asked for.
export * from './definition.ts';
export type * from './kernel/GeometryKernel.ts';
export type * from './builders/types.ts';
export { RUN_BUILDERS } from './builders/runParts.ts';
export { MOUNTED_BUILDERS } from './builders/mounted.ts';
export {
  DRAFT_ENTRIES,
  OUT_OF_SCOPE,
  type DeclaredJoint,
  type DraftEntry,
  type EntryStatus,
} from './catalogue/draftEntries.ts';
export {
  AssemblyBuilder,
  assemblyBounds,
  runOrder,
  tessellationTolerance,
  toAssembly,
  toAssemblyVector,
  type AssemblyModel,
  type BuiltPart,
  type BuildOptions,
  type Mat3,
  type Opening,
  type PartStatus,
  type PartTransform,
  type RunFrame,
} from './assembly/buildAssembly.ts';
export {
  tessellateModel,
  type EntityRange,
  type PartMesh,
  type SolidMesh,
} from './assembly/tessellateModel.ts';
export {
  describePart,
  type EntityDescriptor,
  type EntityDimension,
  type PartDescription,
} from './topology/describe.ts';
export {
  describeGeometry,
  type EdgeDescriptor,
  type FaceDescriptor,
  type PartDescriptors,
} from './topology/descriptors.ts';
export { derivePorts, type Joint, type JointKind, type Port, type PortKind, type PortsAndJoints } from './ports/ports.ts';
export {
  ZONE_FACTOR,
  deriveZones,
  type Discontinuity,
  type DiscontinuityKind,
  type Measured,
  type MeasurementIssue,
  type Proximity,
  type Zones,
} from './ports/zones.ts';
export { OUTLINE_FACTOR, zoneOutlines, type ZoneOutline } from './ports/zoneOutlines.ts';
export {
  KERNEL_AXISYMMETRY,
  runSection,
  sectionAt,
  type AxisymmetryDeclaration,
  type RunSection,
  type SectionStation,
} from './ports/section.ts';
export {
  DETAILS,
  Detail,
  detailSpec,
  resolveDetail,
  validDetailValue,
  type DetailEffect,
  type DetailKey,
  type DetailSource,
  type DetailSpec,
  type EffectMeasurement,
  type ResolvedValue,
} from './details/constructionDetails.ts';
export {
  applyConstructionDetails,
  withDetailNotes,
  type AppliedDetail,
  type ResolvedDetails,
} from './details/apply.ts';
export {
  GEOMETRY_FORMAT_VERSION,
  RefusedError,
  namingTolerance,
  acceptedIdealisationsOf,
  refusalsOf,
  resolveGeometry,
  stepOf,
  type GeometryMode,
  type Refusal,
  type ResolveOptions,
  type ResolvedGeometry,
  type ResolvedPart,
} from './assembly/resolve.ts';
export { shortHash, stableStringify } from './hash.ts';
// The fluid domain of a chamber, so the modeller's worker can draw it from the model it already
// holds, as the sidecar's POST /fluid-domain does.
export {
  FluidDomainError,
  fluidDomain,
  fluidManifest,
  fluidStep,
  type FluidBoundary,
  type FluidDomain,
  type FluidDomainOptions,
  type FluidFace,
  type FluidZone,
} from './fluid/fluidDomain.ts';
