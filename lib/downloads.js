/**
 * Download capture and DOM image extraction for camofox-browser.
 *
 * Handles Playwright download events, temp file lifecycle, and
 * in-page image source extraction with optional inline data.
 */

import crypto from 'crypto';
import fs from 'node:fs/promises';

const MAX_DOWNLOAD_RECORDS_PER_TAB = 20;
const MAX_DOWNLOAD_INLINE_BYTES = 8 * 1024 * 1024;

// Reserve the worst-case retained size before waiting on browser-owned artifacts.
const perOwner = new Map();
let reservedBytes = 0;
let inFlight = 0;

function reserve(owner) {
  const held = perOwner.get(owner) || 0;
  if (inFlight >= 4 || held + MAX_DOWNLOAD_INLINE_BYTES > 32 * 1024 * 1024 ||
      reservedBytes + MAX_DOWNLOAD_INLINE_BYTES > 64 * 1024 * 1024) return null;
  let reserved = MAX_DOWNLOAD_INLINE_BYTES;
  function retain(bytes) {
    const delta = bytes - reserved;
    reservedBytes += delta;
    const total = (perOwner.get(owner) || 0) + delta;
    if (total) perOwner.set(owner, total);
    else perOwner.delete(owner);
    reserved = bytes;
  }
  reservedBytes += reserved;
  perOwner.set(owner, held + reserved);
  return retain;
}

function sanitizeFilename(value) {
  return String(value || 'download.bin')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .trim()
    .slice(0, 200) || 'download.bin';
}

function guessMimeTypeFromName(value) {
  const normalized = String(value || '').toLowerCase();
  if (normalized.endsWith('.png')) return 'image/png';
  if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) return 'image/jpeg';
  if (normalized.endsWith('.webp')) return 'image/webp';
  if (normalized.endsWith('.gif')) return 'image/gif';
  if (normalized.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

async function removeDownloadFileIfPresent(record) {
  if (record?.download) {
    await record.download.delete().catch(() => {});
    record.retain(0);
    return;
  }
  const filePath = record?.filePath;
  if (!filePath) return;
  await fs.unlink(filePath).catch(() => {});
}

async function trimTabDownloads(tabState) {
  while (tabState.downloads.length > MAX_DOWNLOAD_RECORDS_PER_TAB) {
    const stale = tabState.downloads.shift();
    await removeDownloadFileIfPresent(stale);
  }
}

async function clearTabDownloads(tabState) {
  const entries = Array.isArray(tabState.downloads) ? [...tabState.downloads] : [];
  tabState.downloads = [];
  await Promise.all(entries.map(removeDownloadFileIfPresent));
}

async function clearSessionDownloads(session) {
  if (!session || !session.tabGroups) return;
  const tasks = [];
  for (const group of session.tabGroups.values()) {
    for (const tabState of group.values()) {
      tasks.push(clearTabDownloads(tabState));
    }
  }
  await Promise.all(tasks);
}

function downloadEventOccurredSince(tabState, sequence) {
  return (tabState.downloadEventSequence || 0) > sequence;
}

async function clickWithDownloadGuard(tabState, click) {
  const downloadSequence = tabState.downloadEventSequence || 0;
  try {
    return await click();
  } catch (err) {
    if (downloadEventOccurredSince(tabState, downloadSequence)) return;
    throw err;
  }
}

function attachDownloadListener(tabState, tabId, log, pluginEvents, userId) {
  if (tabState.downloadListenerAttached) return;
  tabState.downloadListenerAttached = true;

  const page = tabState.page;
  page.once?.('close', () => { void clearTabDownloads(tabState); });
  page.on('download', async download => {
    tabState.downloadEventSequence = (tabState.downloadEventSequence || 0) + 1;
    const entries = tabState.downloads;
    const retain = reserve(userId);
    if (!retain) {
      await download.cancel().catch(() => {});
      await download.delete().catch(() => {});
      return;
    }
    inFlight++;
    const id = crypto.randomUUID();
    const suggestedFilename = sanitizeFilename(download.suggestedFilename());
    const url = String(download.url() || '').slice(0, 8192);
    let published = false;
    try {
      pluginEvents?.emit('tab:download:start', { userId, tabId, filename: suggestedFilename, url });
      // Playwright owns the file and deletes it at context teardown. Never duplicate it in /tmp.
      const filePath = await download.path();
      const bytes = (await fs.stat(filePath)).size;
      if (bytes > MAX_DOWNLOAD_INLINE_BYTES || page.isClosed() || entries !== tabState.downloads) return;
      await fs.chmod(filePath, 0o600);
      if (page.isClosed() || entries !== tabState.downloads) return;
      retain(bytes);
      entries.push({ id, tabId, url, suggestedFilename, mimeType: guessMimeTypeFromName(suggestedFilename),
        bytes, createdAt: new Date().toISOString(), filePath, failure: null, download, retain });
      published = true;
      if (url) tabState.visitedUrls.add(url);
      pluginEvents?.emit('tab:download:complete', { userId, tabId, filename: suggestedFilename, path: filePath, size: bytes });
      log('info', 'download captured', { bytes });
    } catch {
      log('warn', 'download unavailable');
    } finally {
      if (!published) {
        await download.delete().catch(() => {});
        retain(0);
      }
      await trimTabDownloads(tabState);
      inFlight--;
    }
  });
}

/**
 * Build the response array for GET /tabs/:tabId/downloads.
 */
async function getDownloadsList(tabState, { includeData = false, maxBytes = MAX_DOWNLOAD_INLINE_BYTES } = {}) {
  const snapshot = Array.isArray(tabState.downloads) ? [...tabState.downloads] : [];
  const downloads = [];
  let remaining = Math.min(maxBytes, MAX_DOWNLOAD_INLINE_BYTES);

  for (const entry of snapshot) {
    const item = {
      id: entry.id,
      url: entry.url,
      suggestedFilename: entry.suggestedFilename,
      mimeType: entry.mimeType,
      bytes: entry.bytes,
      createdAt: entry.createdAt,
      failure: entry.failure,
    };

    if (includeData && entry.filePath && !entry.failure) {
      if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > remaining) {
        item.dataSkipped = 'max_bytes_exceeded';
      } else {
        try {
          const handle = await fs.open(entry.filePath, 'r');
          try {
            if ((await handle.stat()).size !== entry.bytes) throw new Error();
            const raw = Buffer.alloc(entry.bytes);
            let offset = 0;
            while (offset < raw.length) {
              const { bytesRead } = await handle.read(raw, offset, raw.length - offset, offset);
              if (!bytesRead) throw new Error();
              offset += bytesRead;
            }
            item.dataBase64 = raw.toString('base64');
            remaining -= entry.bytes;
          } finally {
            await handle.close();
          }
        } catch (err) {
          item.readError = 'download_read_failed';
        }
      }
    }

    downloads.push(item);
  }

  return downloads;
}

export {
  MAX_DOWNLOAD_INLINE_BYTES,
  sanitizeFilename,
  guessMimeTypeFromName,
  clearTabDownloads,
  clearSessionDownloads,
  attachDownloadListener,
  clickWithDownloadGuard,
  downloadEventOccurredSince,
  getDownloadsList,
};
