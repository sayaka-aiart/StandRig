import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { ExternalizedRigAssets, RigAssetManifest } from '@standrig/core/assetManifest';
import { assetHash, putAsset } from '../assetStorage.js';
import { writeAtomicFile } from './modelingSupport.js';
import type { ModelingContext } from './context.js';

// Called inside the modeling service's serialized compare-and-swap section.
// Nothing referenced by the previous manifest is ever removed on rollback.
export async function publishArtwork(
  ctx: Pick<ModelingContext, 'assetsDir' | 'assetManifestPath'>,
  prepared: ExternalizedRigAssets | undefined,
  commit: () => Promise<void>,
) {
  if (!prepared?.files.size) return commit();
  const file = ctx.assetManifestPath;
  const read = async () =>
    readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
  const old = await read();
  const manifest: RigAssetManifest =
    old === undefined ? { format: 'standrig-assets', version: 1, entries: [] } : JSON.parse(old);
  if (manifest.format !== 'standrig-assets' || manifest.version !== 1 || !Array.isArray(manifest.entries))
    throw Error('Invalid asset manifest');
  const existing = new Set(manifest.entries.map((x) => x.sha256));
  const entries = new Map(manifest.entries.map((x) => [x.assetId, x]));
  for (const item of prepared.manifest.entries) entries.set(item.assetId, item);
  const next = JSON.stringify({ ...manifest, entries: [...entries.values()] }) + '\n';
  const created = new Map<string, string>();
  let published = false;
  try {
    for (const [url, bytes] of prepared.files) {
      const digest = path.basename(url, '.png');
      const owned = await putAsset(ctx.assetsDir, digest, bytes);
      if (owned && !existing.has(digest)) created.set(owned, digest);
    }
    if ((await read()) !== old) throw Error('STALE_REVISION asset manifest changed');
    await writeAtomicFile(file, next);
    published = true;
    for (const [url] of prepared.files) {
      const name = path.basename(url);
      if (assetHash(await readFile(path.join(ctx.assetsDir, name))) !== path.basename(name, '.png'))
        throw Error('Asset verification failed');
    }
    await commit();
  } catch (error) {
    try {
      if ((await read()) !== (published ? next : old)) throw Error('Asset manifest changed during rollback');
      if (published) {
        if (old === undefined) await unlink(file);
        else await writeAtomicFile(file, old);
      }
      for (const [object, hash] of created) {
        if (assetHash(await readFile(object)) !== hash) throw Error('Asset changed during rollback');
        await unlink(object);
      }
    } catch (rollback) {
      throw new AggregateError(
        [error, rollback],
        'Artwork transaction failed and rollback encountered a conflict',
      );
    }
    throw error;
  }
}
