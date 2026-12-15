// SPDX-License-Identifier: Apache-2.0
use napi::bindgen_prelude::{Error, Float64Array, Result};
use napi_derive::napi;

fn difference(a: &[u8], b: &[u8]) -> u32 {
    let x = a[3] as i32;
    let y = b[3] as i32;
    let mut err = (x - y).unsigned_abs() * 255;
    for i in 0..3 {
        err = err.max((x * a[i] as i32 - y * b[i] as i32).unsigned_abs());
    }
    (err + 127) / 255
}

// Max-channel error in premultiplied RGBA, silhouette intersection, union, alpha error.
#[napi]
pub fn compare_rgba(a: &[u8], b: &[u8]) -> Result<Float64Array> {
    if a.is_empty() || a.len() != b.len() || a.len() % 4 != 0 {
        return Err(Error::from_reason("Mismatched image buffers"));
    }
    let mut sums = [0u64; 4];
    for (p, q) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        sums[0] += difference(p, q) as u64;
        sums[1] += u64::from(p[3].min(q[3]) >= 128);
        sums[2] += u64::from(p[3].max(q[3]) >= 128);
        sums[3] += p[3].abs_diff(q[3]) as u64;
    }
    Ok(sums.map(|n| n as f64).to_vec().into())
}

// Match a sparse patch of visible pixels at all proposed translations.
// Validate translated coordinates separately to prevent wrapping across scan lines.
#[napi]
pub fn patch_costs(
    a: &[u8],
    b: &[u8],
    width: u32,
    pixels: &[u32],
    shifts: &[i32],
) -> Result<Float64Array> {
    let n = a.len() / 4;
    if width == 0
        || a.len() != b.len()
        || a.len() % 4 != 0
        || n % width as usize != 0
        || pixels.is_empty()
        || pixels.iter().any(|&i| i as usize >= n)
        || shifts.len() % 2 != 0
        || pixels.len().saturating_mul(shifts.len()) > 80_000_000
    {
        return Err(Error::from_reason("Invalid reference search"));
    }
    let w = i64::from(width);
    let h = n as i64 / w;
    let rows: Vec<_> = pixels
        .iter()
        .map(|&i| (i as usize * 4, i64::from(i) % w, i64::from(i) / w))
        .collect();
    let costs: Vec<_> = shifts
        .chunks_exact(2)
        .map(|d| {
            let mut sum = 0u64;
            for &(k, x, y) in &rows {
                let u = x + i64::from(d[0]);
                let v = y + i64::from(d[1]);
                if u < 0 || v < 0 || u >= w || v >= h {
                    sum += 255;
                } else {
                    let j = ((v * w + u) * 4) as usize;
                    sum += u64::from(difference(&a[k..k + 4], &b[j..j + 4]));
                }
            }
            sum as f64 / rows.len() as f64
        })
        .collect();
    Ok(costs.into())
}

#[cfg(test)]
mod tests {
    use super::difference;
    #[test]
    fn invisible_color_and_faded_pixels() {
        assert_eq!(difference(&[255, 0, 0, 0], &[0; 4]), 0);
        assert_eq!(difference(&[255, 0, 0, 128], &[0, 0, 0, 128]), 128);
        assert_eq!(difference(&[255; 4], &[0; 4]), 255);
    }
}
