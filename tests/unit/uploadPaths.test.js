import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import { resolveUploadPaths } from '../../lib/upload-paths.js';

import { getUserPersistencePaths } from '../../lib/persistence.js';

describe('resolveUploadPaths', () => {
  test('allows files and symlinks that resolve inside the upload directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'camofox-uploads-'));
    try {
      const nested = path.join(root, 'nested');
      const file = path.join(nested, 'file.txt');
      await fs.mkdir(nested);
      await fs.writeFile(file, 'ok');
      await fs.symlink(file, path.join(root, 'link.txt'));
      const realFile = await fs.realpath(file);
      await expect(resolveUploadPaths({ uploadsDir: root, filePaths: [file, path.join(root, 'link.txt')] }))
        .resolves.toEqual([realFile, realFile]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test('scopes the staging directory to the authenticated owner', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'camofox-owner-'));
    try {
      const { userDir } = getUserPersistencePaths(root, 'reader');
      await fs.mkdir(userDir);
      const own = path.join(userDir, 'article.txt');
      const shared = path.join(root, 'shared.txt');
      await fs.writeFile(own, 'fixture');
      await fs.writeFile(shared, 'fixture');
      const scope = { uploadsDir: root, tenantId: 'reader' };
      await expect(resolveUploadPaths({ ...scope, filePaths: [own] })).resolves.toEqual([await fs.realpath(own)]);
      await expect(resolveUploadPaths({ ...scope, filePaths: [shared] })).rejects.toMatchObject({ code: 'upload_path_outside_root' });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test('rejects traversal and symlinks outside the upload directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'camofox-uploads-'));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'camofox-outside-'));
    try {
      const outsideFile = path.join(outside, 'secret.txt');
      await fs.writeFile(outsideFile, 'secret');
      await fs.symlink(outsideFile, path.join(root, 'escape.txt'));
      await expect(resolveUploadPaths({ uploadsDir: root, filePaths: [outsideFile] }))
        .rejects.toMatchObject({ code: 'upload_path_outside_root' });
      await expect(resolveUploadPaths({ uploadsDir: root, filePaths: [path.join(root, 'escape.txt')] }))
        .rejects.toMatchObject({ code: 'upload_path_outside_root' });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
  test('rejects empty, relative, and non-regular file paths', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'camofox-uploads-'));
    try {
      const directory = path.join(root, 'directory');
      await fs.mkdir(directory);

      await expect(resolveUploadPaths({ uploadsDir: root, filePaths: [''] }))
        .rejects.toMatchObject({ code: 'invalid_upload_path' });
      await expect(resolveUploadPaths({ uploadsDir: root, filePaths: ['relative.txt'] }))
        .rejects.toMatchObject({ code: 'invalid_upload_path' });
      await expect(resolveUploadPaths({ uploadsDir: root, filePaths: [directory] }))
        .rejects.toMatchObject({ code: 'invalid_upload_path' });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test('rejects an unavailable upload directory', async () => {
    await expect(resolveUploadPaths({
      uploadsDir: path.join(os.tmpdir(), 'camofox-missing-uploads-directory'),
      filePaths: [path.join(os.tmpdir(), 'fixture.txt')],
    })).rejects.toMatchObject({ code: 'uploads_dir_not_found' });
  });
});
