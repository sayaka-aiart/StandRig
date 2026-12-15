// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::{Env, Error, Float64ArraySlice, Result};
use napi_derive::napi;

const EPS: f64 = 1e-8;

fn edge(xy: &[f64], i: &[u32]) -> [f64; 4] {
    let (a, b, c) = (2 * i[0] as usize, 2 * i[1] as usize, 2 * i[2] as usize);
    [
        xy[b] - xy[a],
        xy[c] - xy[a],
        xy[b + 1] - xy[a + 1],
        xy[c + 1] - xy[a + 1],
    ]
}

// Match the operation order, degeneracy threshold and signed area in artMeshDistortion.ts.
#[napi]
pub fn measure_triangles<'env>(
    env: &'env Env,
    rest: &[f64],
    posed: &[f64],
    indices: &[u32],
) -> Result<Float64ArraySlice<'env>> {
    if rest.len() != posed.len()
        || !rest.len().is_multiple_of(2)
        || !indices.len().is_multiple_of(3)
        || indices.iter().any(|&i| i as usize >= rest.len() / 2)
    {
        return Err(Error::from_reason("Invalid triangle arrays"));
    }
    let mut metrics = vec![0.0; indices.len() * 2];
    for (tri, out) in indices.chunks_exact(3).zip(metrics.chunks_exact_mut(6)) {
        let [a, b, c, d] = edge(rest, tri);
        let det = a * d - b * c;
        if det.abs() <= EPS {
            out.copy_from_slice(&[f64::INFINITY, f64::INFINITY, f64::INFINITY, 0.0, 0.0, 1.0]);
            continue;
        }
        let [x, y, z, w] = edge(posed, tri);
        let (ia, ib, ic, id) = (d / det, -b / det, -c / det, a / det);
        let (u, v, r, s) = (
            x * ia + y * ic,
            x * ib + y * id,
            z * ia + w * ic,
            z * ib + w * id,
        );
        let area = u * s - v * r;
        let (m, n, p) = (u * u + r * r, u * v + r * s, v * v + s * s);
        let disc = ((m - p) * (m - p) + 4.0 * n * n).sqrt();
        let hi = ((m + p + disc) / 2.0).sqrt();
        let lo = ((m + p - disc) / 2.0).max(0.0).sqrt();
        let bad = lo <= EPS || !lo.is_finite() || !hi.is_finite();
        let ratio = |x: f64| if bad { f64::INFINITY } else { x.max(1.0) };
        out.copy_from_slice(&[
            ratio(hi),
            ratio(1.0 / lo),
            ratio(hi / lo),
            area.abs(),
            (area < 0.0) as u8 as f64,
            bad as u8 as f64,
        ]);
    }
    // A JS-owned ArrayBuffer is accounted for by the runtime even in long synchronous pose sweeps.
    Float64ArraySlice::copy_from(env, metrics)
}
