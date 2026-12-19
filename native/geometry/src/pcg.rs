// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::{Error, Float64Array, Result};
use napi_derive::napi;

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).fold(0.0, |s, (u, v)| s + u * v)
}

// Jacobi-preconditioned CG. Keep all reductions in row/vertex order, just like the TS path.
// Result header: status (0 OK, 1 singular, 2 non-finite, 3 not converged),
// iterations, residual, preconditioned residual, stagnated, followed by the solution.
#[napi]
pub fn iterate_pcg(
    rows: &[u32],
    cols: &[u32],
    values: &[f64],
    initial: &[f64],
    residual: &[f64],
    diagonal: &[f64],
    config: &[f64],
) -> Result<Float64Array> {
    let n = initial.len();
    if n == 0
        || rows.len() != n + 1
        || rows[0] != 0
        || rows[n] as usize != values.len()
        || cols.len() != values.len()
        || cols.iter().any(|&i| i as usize >= n)
        || rows.windows(2).any(|p| p[0] > p[1])
        || diagonal.len() != n
        || residual.len() != n
        || diagonal.iter().any(|d| !d.is_finite() || *d <= 0.0)
        || config.len() != 4
        || !config.iter().all(|v| v.is_finite())
        || config[0] < 0.0
        || config[0] > 1_000_000.0
        || config[0].fract() != 0.0
        || config[2] < 3.0
    {
        return Err(Error::from_reason(
            "Invalid PCG arrays or iteration options",
        ));
    }
    let limit = config[0] as usize;
    let window = (config[2] as usize).min(limit + 1);
    let mut out = vec![0.0; n + 5];
    let (h, x) = out.split_at_mut(5);
    x.copy_from_slice(initial);
    let mut r = residual.to_vec();
    let mut z: Vec<_> = r.iter().zip(diagonal).map(|(a, b)| a / b).collect();
    let mut p = z.clone();
    let mut ap = vec![0.0; n];
    let mut rz = dot(&r, &z);
    let first = dot(&r, &r).sqrt();
    let mut history = vec![first; window + 1];
    h[0] = 3.0;
    h[2] = first;
    h[3] = dot(&z, &z).sqrt();
    for k in 1..=limit {
        for i in 0..n {
            let mut s = 0.0;
            for j in rows[i] as usize..rows[i + 1] as usize {
                s += values[j] * p[cols[j] as usize];
            }
            ap[i] = s;
        }
        let den = dot(&p, &ap);
        if !den.is_finite() || den <= 0.0 {
            h[0] = 1.0;
            h[4] = 1.0;
            break;
        }
        let alpha = rz / den;
        for i in 0..n {
            x[i] += alpha * p[i];
            r[i] -= alpha * ap[i];
            z[i] = r[i] / diagonal[i];
        }
        h[1] = k as f64;
        h[2] = dot(&r, &r).sqrt();
        h[3] = dot(&z, &z).sqrt();
        if !h[2].is_finite() || x.iter().any(|a| !a.is_finite()) {
            h[0] = 2.0;
            break;
        }
        if h[2] / first <= config[1] {
            h[0] = 0.0;
            break;
        }
        if k >= window && h[2] / history[(k - window) % (window + 1)].max(1e-30) >= config[3] {
            h[4] = 1.0;
            break;
        }
        history[k % (window + 1)] = h[2];
        let next = dot(&r, &z);
        if !next.is_finite() || next <= 0.0 {
            h[0] = 1.0;
            break;
        }
        let beta = next / rz;
        for i in 0..n {
            p[i] = z[i] + beta * p[i];
        }
        rz = next;
    }
    Ok(out.into())
}
