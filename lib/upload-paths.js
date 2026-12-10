import fs from 'node:fs/promises';
import path from 'node:path';
import { getUserPersistencePaths } from './persistence.js';

function uploadPathError(message, code) {
  return Object.assign(new Error(message), { statusCode: 400, code });
}

function isInside(basePath, targetPath) {
  const relative = path.relative(basePath, targetPath);
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

export async function resolveUploadPaths({ uploadsDir, tenantId, filePaths }) {
  if (!Array.isArray(filePaths) || !filePaths.length || filePaths.length > 8) {
    throw uploadPathError('Expected between one and eight files', 'invalid_upload_count');
  }
  let totalBytes = 0;
  let realUploadsDir;
  const configuredRoot = tenantId ? getUserPersistencePaths(uploadsDir, tenantId).userDir : uploadsDir;
  try {
    realUploadsDir = await fs.realpath(uploadsDir);
    if (tenantId) {
      const { userDir } = getUserPersistencePaths(realUploadsDir, tenantId);
      if (await fs.realpath(userDir) !== userDir) throw uploadPathError('Invalid tenant staging directory', 'invalid_upload_path');
      realUploadsDir = userDir;
    }
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw uploadPathError('Upload directory is not available', 'uploads_dir_not_found');
    }
    throw err;
  }

  return Promise.all(filePaths.map(async (filePath) => {
    if (typeof filePath !== 'string' || !filePath) {
      throw uploadPathError('path entries must be non-empty strings', 'invalid_upload_path');
    }
    if (!path.isAbsolute(filePath)) {
      throw uploadPathError('path entries must be absolute paths within the upload directory', 'invalid_upload_path');
    }

    if (tenantId && !isInside(configuredRoot, filePath) && !isInside(realUploadsDir, filePath)) {
      throw uploadPathError('File outside tenant staging directory', 'upload_path_outside_root');
    }

    let realFilePath;
    try {
      realFilePath = await fs.realpath(filePath);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw uploadPathError(`file not found in upload directory: ${filePath}`, 'file_not_found');
      }
      throw err;
    }

    if (!isInside(realUploadsDir, realFilePath)) {
      throw uploadPathError('path resolves outside the upload directory', 'upload_path_outside_root');
    }

    const stat = await fs.stat(realFilePath);
    if (!stat.isFile()) {
      throw uploadPathError('path must identify a file', 'invalid_upload_path');
    }
    if (tenantId && Date.now() - stat.mtimeMs > 24 * 3600 * 1000) {
      throw uploadPathError('Staged file has expired', 'upload_expired');
    }
    totalBytes += stat.size;
    if (totalBytes > 20 * 1024 * 1024) throw uploadPathError('Upload exceeds 20 MiB', 'upload_too_large');
    return realFilePath;
  }));
}
