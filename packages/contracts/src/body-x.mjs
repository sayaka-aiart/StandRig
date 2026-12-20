// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
const n = z.number(),
  positive = n.positive(),
  pixel = n.int(),
  index = pixel.nonnegative();
const id = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,95}$/)
  .refine((x) => !['root', 'constructor', 'prototype'].includes(x));
const point = z.tuple([n, n]),
  range = point.refine(([a, b]) => a < b, 'Expected an increasing interval');
const ids = z.array(id).min(1);
const rows = z.array(z.tuple([n, n, n, n, n])).min(2);
const blend = z.enum(['normal', 'multiply', 'screen', 'additive', 'color-dodge', 'overlay', 'soft-light']);
const join = { start: id.optional(), blend: range.optional(), across: range.optional() };
const profile = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('sections'),
    rows,
    mask: ids.optional(),
    relief: positive.optional(),
    ...join
  }),
  z.strictObject({ type: z.literal('graduated'), rows, x: n.optional(), ...join }),
  z.strictObject({ type: z.literal('join'), start: id, end: id, blend: range }),
  z.strictObject({
    type: z.literal('plate'),
    depth: n,
    width: positive.optional(),
    turn: n.optional(),
    lean: n.optional(),
    edge: n.optional()
  }),
  z.strictObject({ type: z.literal('trail'), base: id, stop: n, z: n }),
  z.strictObject({ type: z.literal('level'), base: id, y: n, spread: n }),
  z.strictObject({
    type: z.literal('offset'),
    base: id,
    z: n.optional(),
    plate: z.tuple([n, n, n, n.nonnegative(), positive, positive]).optional()
  }),
  z.strictObject({ type: z.enum(['shoe-side', 'shoe-rear']), base: z.enum(['legL', 'legR']) })
]);
const layer = z
  .strictObject({
    name: z.string().min(1).optional(),
    bind: id,
    role: z.enum([
      'clothing',
      'torso',
      'neck',
      'upper-arm',
      'forearm',
      'hand',
      'accessory',
      'soft-tissue',
      'unknown'
    ]),
    file: z.string().min(1).optional(),
    at: z.tuple([pixel, pixel]).optional(),
    psdId: index.optional(),
    sourceIds: z.array(index).optional(),
    blend: blend.optional(),
    opacity: n.min(0).max(1).optional(),
    step: pixel.positive().default(16),
    snap: pixel.positive().optional(),
    soleLock: z.boolean().optional(),
    order: z
      .array(point)
      .min(1)
      .refine(
        (v) => v.some(([x]) => x === 0) && v.every(([x], i) => Math.abs(x) <= 40 && (!i || x > v[i - 1][0])),
        'Use increasing angles within ±40 including zero'
      )
  })
  .refine(
    (t) => (t.file !== undefined ? t.psdId === undefined : t.psdId !== undefined && !t.at),
    'Use either file with optional at, or psdId'
  );
export const bodyXPlan = z
  .strictObject({
    format: z.literal(1),
    label: z.string().min(1),
    canvas: z.tuple([pixel.positive(), pixel.positive()]),
    neck: point,
    sole: point,
    sourceSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    targetManifest: z.string().optional(),
    preset: z.string().optional(),
    layers: z.record(id, layer).refine((o) => Object.keys(o).length >= 2, 'Supply at least two separated layers'),
    measurePsd: z.record(id, index).default({}),
    measures: z.record(id, z.tuple([ids, n, z.enum(['half', 'lateral', 'width']), positive])).default({}),
    paired: z
      .record(id, z.strictObject({ left: n, right: n, angle: positive.max(90), units: positive.optional() }))
      .default({}),
    overrides: z.record(id, n).default({}),
    profiles: z.record(id, profile).default({}),
    shoulderBlend: range.optional(),
    foot: z
      .strictObject({
        toe: n.optional(),
        heel: n.optional(),
        legRelief: n.nonnegative().optional(),
        halfWidth: positive.optional(),
        blend: range.optional(),
        profile: z
          .array(z.tuple([n, n, n, n, n, n]))
          .min(2)
          .optional()
      })
      .optional()
  })
  .refine((p) => p.sole[1] > p.neck[1], 'The soles must be below the neck');
