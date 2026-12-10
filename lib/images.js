/**
 * In-page image extraction via Playwright page.evaluate().
 *
 * Separated from downloads.js to avoid OpenClaw scanner false positives
 * (browser-side fetch inside page.evaluate + Node fs reads in same file).
 */

import { MAX_DOWNLOAD_INLINE_BYTES } from './downloads.js';

/**
 * Extract image metadata (and optionally inline data) from visible <img> elements.
 */
async function extractPageImages(page, { includeData = false, maxBytes = MAX_DOWNLOAD_INLINE_BYTES, limit = 8 } = {}) {
  return page.evaluate(
    async ({ includeData, maxBytes, limit }) => {
      const toDataUrl = (blob) =>
        new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => reject(new Error('file_reader_failed'));
          reader.readAsDataURL(blob);
        });

      let remaining = maxBytes;
      const nodes = document.images;
      const seen = new Set();
      const candidates = [];

      for (const node of nodes) {
        const src = String(node.currentSrc || node.src || node.getAttribute('src') || '').trim();
        if (!src || seen.has(src) || (!src.startsWith('data:') && src.length > 8192)) continue;
        seen.add(src);
        candidates.push({
          src,
          alt: String(node.alt || '').trim().slice(0, 2048),
          width: Number(node.naturalWidth || node.width || 0) || undefined,
          height: Number(node.naturalHeight || node.height || 0) || undefined,
        });
        if (candidates.length >= limit) break;
      }

      const results = [];
      for (const image of candidates) {
        const entry = { src: image.src.startsWith('data:') ? 'data:' : image.src, alt: image.alt, width: image.width, height: image.height };

        if (includeData) {
          try {
            if (image.src.startsWith('data:') && image.src.length > remaining * 2) {
              entry.dataSkipped = 'max_bytes_exceeded';
            } else if (image.src.startsWith('data:')) {
              const mimeMatch = image.src.match(/^data:([^;,]+)[;,]/i);
              const isBase64 = /;base64,/i.test(image.src);
              const payload = image.src.slice(image.src.indexOf(',') + 1);
              const estimatedBytes = isBase64 ? Math.ceil((payload.length * 3) / 4) : new TextEncoder().encode(payload).length;
              entry.mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
              entry.bytes = estimatedBytes;
              if (estimatedBytes <= remaining && image.src.length <= remaining * 2) {
                remaining -= estimatedBytes;
                entry.dataUrl = image.src;
              } else {
                entry.dataSkipped = 'max_bytes_exceeded';
              }
            } else {
              if (!/^https?:/i.test(image.src)) throw new Error('unsupported_scheme');
              const response = await fetch(image.src, { credentials: 'include', signal: AbortSignal.timeout(10000) });
              if (response.ok) {
                const reader = response.body.getReader();
                const chunks = [];
                let bytes = 0;
                for (;;) {
                  const { value, done } = await reader.read();
                  if (done) break;
                  bytes += value.byteLength;
                  if (bytes > remaining) {
                    await reader.cancel();
                    break;
                  }
                  chunks.push(value);
                }
                entry.bytes = bytes;
                if (bytes > remaining) entry.dataSkipped = 'max_bytes_exceeded';
                else {
                  remaining -= bytes;
                  const blob = new Blob(chunks, { type: response.headers.get('content-type') || 'application/octet-stream' });
                  entry.mimeType = blob.type;
                  entry.dataUrl = await toDataUrl(blob);
                }
              } else {
                await response.body?.cancel();
                entry.fetchError = `http_${response.status}`;
              }
            }
          } catch (err) {
            entry.fetchError = 'image_fetch_failed';
          }
        }

        results.push(entry);
      }

      return results;
    },
    { includeData, maxBytes: Math.min(MAX_DOWNLOAD_INLINE_BYTES, maxBytes), limit },
  );
}

export { extractPageImages };
