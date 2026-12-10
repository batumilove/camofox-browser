import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function getUserPersistencePaths(profileDir, userId) {
  const rootDir = path.resolve(profileDir);
  const safeUserDir = crypto
    .createHash('sha256')
    .update(String(userId))
    .digest('hex')
    .slice(0, 32);

  const userDir = path.join(rootDir, safeUserDir);
  return {
    rootDir,
    userDir,
    storageStatePath: path.join(userDir, 'storage-state.json'),
    metaPath: path.join(userDir, 'meta.json'),
  };
}

// Called under the same directory lock used to publish a checkpoint.
async function expireProfile(userDir, ttlMs, now = Date.now()) {
  if (!ttlMs) return false;
  const file = path.join(userDir, 'storage-state.json');
  const stat = await fs.lstat(file).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (!stat?.isFile() || now - stat.mtimeMs <= ttlMs) return false;
  await fs.rm(userDir, { recursive: true, force: true });
  return true;
}

async function loadPersistedStorageState(profileDir, userId, logger = console) {
  if (!profileDir) return undefined;

  const { storageStatePath, userDir, metaPath } = getUserPersistencePaths(profileDir, userId);

  try {
    await fs.chmod(userDir, 0o700);
    await fs.chmod(storageStatePath, 0o600);
    await fs.chmod(metaPath, 0o600).catch(err => { if (err.code !== 'ENOENT') throw err; });
    const raw = await fs.readFile(storageStatePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    if (!Array.isArray(parsed.cookies)) return undefined;
    if (parsed.origins !== undefined && !Array.isArray(parsed.origins)) return undefined;
    return storageStatePath;
  } catch (err) {
    if (err?.code === 'ENOENT') return undefined;
    logger?.warn?.('failed to load persisted storage state', {
      userId: String(userId),
      storageStatePath,
      error: err?.message || String(err),
    });
    return undefined;
  }
}

async function persistStorageState({
  profileDir,
  userId,
  context,
  storageState,
  shouldPublish,
  publish,
  logger = console,
  indexedDB = false,
}) {
  if (!profileDir || (!context && !storageState)) {
    return { persisted: false, reason: 'disabled' };
  }

  const { userDir, storageStatePath, metaPath } = getUserPersistencePaths(profileDir, userId);
  const suffix = `.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID()}`;
  const tmpStoragePath = `${storageStatePath}${suffix}`;
  const tmpMetaPath = `${metaPath}${suffix}`;

  try {
    const state = storageState || await context.storageState(indexedDB ? { indexedDB: true } : {});
    const publishPreparedState = async () => {
      if (shouldPublish && !shouldPublish()) return false;
      await fs.mkdir(userDir, { recursive: true, mode: 0o700 });
      await fs.chmod(userDir, 0o700);
      await fs.writeFile(tmpStoragePath, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      await fs.rename(tmpStoragePath, storageStatePath);
      await fs.writeFile(
        tmpMetaPath,
        JSON.stringify({ updatedAt: new Date().toISOString() }),
        { flag: 'wx', mode: 0o600 },
      );
      await fs.rename(tmpMetaPath, metaPath);
      return true;
    };
    const published = publish
      ? await publish(publishPreparedState)
      : await publishPreparedState();
    if (!published) {
      await fs.unlink(tmpStoragePath).catch(() => {});
      await fs.unlink(tmpMetaPath).catch(() => {});
      return { persisted: false, reason: 'superseded' };
    }
    return { persisted: true, userDir, storageStatePath, metaPath };
  } catch (err) {
    await fs.unlink(tmpStoragePath).catch(() => {});
    await fs.unlink(tmpMetaPath).catch(() => {});
    logger?.warn?.('failed to persist storage state', {
      userId: String(userId),
      storageStatePath,
      error: err?.message || String(err),
    });
    return { persisted: false, reason: 'error', error: err };
  }
}

export {
  expireProfile,
  getUserPersistencePaths,
  loadPersistedStorageState,
  persistStorageState,
};
