// Node only. Keep native loading outside the browser renderer and its dependency graph.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { TriangleKernel } from "./artMeshDistortion.js";

export function loadGeometryBackend(requested = process.env.STANDRIG_GEOMETRY ?? "auto") {
  if (requested === "typescript") return { active: "typescript" as const };
  if (requested !== "auto" && requested !== "rust") throw new Error("Invalid STANDRIG_GEOMETRY");
  try {
    const folder = new URL("../../../native/geometry/", import.meta.url);
    const {sha256} = JSON.parse(readFileSync(new URL("notices/dependencies.json",folder),"utf8"));
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid geometry manifest");
    const file = fileURLToPath(new URL("standrig_geometry-"+sha256+".node", folder));
    const addon = createRequire(import.meta.url)(file) as { geometryAbi(): number; measureTriangles: TriangleKernel };
    if (addon.geometryAbi() !== 1 || typeof addon.measureTriangles !== "function") throw Error("Unsupported geometry ABI");
    return { active: "rust" as const, measure: addon.measureTriangles };
  } catch (e) {
    const reason = e instanceof Error ? e.message.split("\n")[0] : "Native geometry unavailable";
    if (requested === "rust") console.warn("StandRig geometry using TypeScript", reason);
    return { active: "typescript" as const, reason };
  }
}
export const geometryBackend = loadGeometryBackend();
