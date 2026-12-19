// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("../native/geometry/", import.meta.url));
const platform = { win32: "standrig_geometry.dll", linux: "libstandrig_geometry.so", darwin: "libstandrig_geometry.dylib" }[process.platform];
if (!platform) throw new Error("Use the TypeScript backend on this platform");
const labArg = process.argv.indexOf("--lab");
const lab = labArg < 0 ? null : resolve(process.argv[labArg + 1]);
if (lab && JSON.parse(readFileSync(join(lab, "package.json"), "utf8")).name !== "standrig-geometry-lab") throw new Error("Expected a Geometry Lab checkout");
const host = execFileSync("rustc", ["-vV"], {encoding:"utf8"}).match(/^host: (\S+)/m)[1];
const cargo = (...args) => execFileSync("cargo", args, { cwd: root, encoding: "utf8", maxBuffer: 16 << 20 });
cargo("build", "--locked", "--release", "--target-dir", "target", "--target", host);
const { packages } = JSON.parse(cargo("metadata", "--format-version", "1", "--locked", "--filter-platform", host));
const source = join(root, "target", host, "release", platform);
const notices = [];
const selected = new Map([
  ["MIT","MIT"], ["ISC","ISC"], ["MIT OR Apache-2.0","MIT"], ["Apache-2.0 OR MIT","MIT"],
  ["Unlicense OR MIT","MIT"], ["(MIT OR Apache-2.0) AND Unicode-3.0","MIT AND Unicode-3.0"]
]);
for (const pkg of packages.filter(p => p.source)) {
  const dir = dirname(pkg.manifest_path);
  const texts = readdirSync(dir).filter(n => /^(licen[cs]e|copying|notice|copyright)([.\-_]|$)/i.test(n))
    .map(name => readFileSync(join(dir, name), "utf8"));
  // These crates omit the workspace license. The three pinned source revisions have identical LICENSE files.
  if (!texts.length && /^napi($|-)/.test(pkg.name) && pkg.license === "MIT") texts.push(readFileSync(join(root, "LICENSE.napi-rs"), "utf8"));
  if (!texts.length || !pkg.license) throw new Error("Review missing license for " + pkg.name);
  const selectedLicense = selected.get(pkg.license);
  if (!selectedLicense || (selectedLicense.includes("MIT") && !texts.some(t=>/permission is hereby granted/i.test(t)))
      || (selectedLicense.includes("Unicode-3.0") && !texts.some(t=>/UNICODE LICENSE V3/i.test(t)))) {
    throw new Error("Review dependency terms for " + pkg.name + " " + pkg.version);
  }
  notices.push({ name: pkg.name, version: pkg.version, license: pkg.license, selectedLicense, texts });
}
const sha256 = createHash("sha256").update(readFileSync(source)).digest("hex");
for (const dir of [root, ...(lab ? [join(lab, "native")] : [])]) {
  mkdirSync(join(dir, "notices"), { recursive: true });
  // Running Windows processes lock a loaded addon. Publish a new version for the next start.
  const dest = join(dir, "standrig_geometry-" + sha256 + ".node");
  if (!existsSync(dest)) copyFileSync(source, dest);
  if (createHash("sha256").update(readFileSync(dest)).digest("hex") !== sha256) throw Error("Damaged native module");
  const api = createRequire(import.meta.url)(dest);
  if (api.geometryAbi() !== 1 || !api.iteratePcg || !api.measureTriangles || !api.compareRgba || !api.patchCosts) throw new Error("Invalid geometry module");
  const manifest = join(dir, "notices", "dependencies.json");
  const temporary = manifest + "." + process.pid;
  writeFileSync(temporary, JSON.stringify({host, sha256, dependencies: notices}, null, 2));
  renameSync(temporary, manifest);
  console.log(dest, host, sha256, notices.length, "dependency notices");
}
