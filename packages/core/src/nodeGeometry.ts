// Node only. Keep native loading outside the browser renderer and its dependency graph.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { TriangleKernel } from "./artMeshDistortion.js";

import type { CompareRgba, PatchCosts } from "./imageMetrics.js";
import type { PcgKernel } from "./meshFit.js";

export interface GeometryKernels {
  active:"typescript"|"rust";
  measure?:TriangleKernel;
  compare?:CompareRgba;
  patches?:PatchCosts;
  pcg?:PcgKernel;
  reason?:string;
}
export function loadGeometryBackend(requested = process.env.STANDRIG_GEOMETRY ?? "auto"):GeometryKernels {
  if (requested === "typescript") return { active: "typescript" as const };
  if (requested !== "auto" && requested !== "rust") throw new Error("Invalid STANDRIG_GEOMETRY");
  try {
    const folder = new URL("../../../native/geometry/", import.meta.url);
    const {sha256} = JSON.parse(readFileSync(new URL("notices/dependencies.json",folder),"utf8"));
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid geometry manifest");
    const file = fileURLToPath(new URL("standrig_geometry-"+sha256+".node", folder));
    const addon = createRequire(import.meta.url)(file) as { geometryAbi(): number; measureTriangles: TriangleKernel;
      compareRgba?:CompareRgba; patchCosts?:PatchCosts; iteratePcg?:PcgKernel };
    if (addon.geometryAbi() !== 1 || typeof addon.measureTriangles !== "function") throw Error("Unsupported geometry ABI");
    return { active: "rust" as const, measure: addon.measureTriangles,
      compare:addon.compareRgba, patches:addon.patchCosts, pcg:addon.iteratePcg };
  } catch (e) {
    const reason = e instanceof Error ? e.message.split("\n")[0] : "Native geometry unavailable";
    if (requested === "rust") console.warn("StandRig geometry using TypeScript", reason);
    return { active: "typescript" as const, reason };
  }
}
export const geometryBackend = loadGeometryBackend();
