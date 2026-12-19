// SPDX-License-Identifier: Apache-2.0
mod images;
mod pcg;
mod triangles;
use napi_derive::napi;

#[napi]
pub fn geometry_abi() -> u32 {
    1
}
