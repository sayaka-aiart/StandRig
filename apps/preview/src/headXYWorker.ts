// SPDX-License-Identifier: Apache-2.0
import { auditHeadXY } from "@standrig/core/headXYQa";

self.onmessage = ({data}) => {
  try {
    const audit = auditHeadXY(data.rig, data.request, {}, (done,total)=>self.postMessage({done,total}));
    self.postMessage({audit});
  } catch (error) {
    self.postMessage({error:error instanceof Error ? error.message : String(error)});
  }
};
