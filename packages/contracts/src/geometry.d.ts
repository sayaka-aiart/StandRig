import type { ZodType } from "zod";
import type { ProjectionRequest } from "@standrig/core/depthProjection";
import type { HandleRequest } from "@standrig/core/geometryCandidates";
import type { OcclusionRequest } from "@standrig/core/occlusionCandidates";
import type { SwayRequest } from "@standrig/core/swayCandidates";
import type { ExtensionRequest } from "@standrig/core/extensionCandidates";
import type { JoinRequest } from "@standrig/core/joinCandidates";

export const geometryRequestSchema: ZodType<{
  expectedRevision?: string;
  candidateId?: string;
  proposal: ProjectionRequest | JoinRequest | ExtensionRequest | ({mode:"handles"} & HandleRequest) | ({mode:"occlusion"} & OcclusionRequest) | ({mode:"sway"} & SwayRequest);
}>;
