// SPDX-License-Identifier: Apache-2.0
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {runExposureSweep} from "@standrig/core/exposureQa";
const model=JSON.parse(readFileSync(process.argv[2]??new URL("../examples/sample.standrig.json",import.meta.url)));
for (const radius of [0,4,16]) {
  const times=[],hash=createHash("sha256");
  let summary;
  for(let index=-2;index<11;index++) {
    const start=performance.now();
    const result=await runExposureSweep(model,".",{poses:["neutral","face-left","face-right","face-up","face-down"],regions:["full","neck"],motionRadius:radius,width:192,height:216});
    const elapsed=performance.now()-start;
    if (index>=0) times.push(elapsed);
    hash.update(JSON.stringify(result));
    summary=result.summary;
  }
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({radius,medianMs:times[5],p95Ms:times[10],maxRSSKiB:process.resourceUsage().maxRSS,summary,hash:hash.digest("hex")}));
}
