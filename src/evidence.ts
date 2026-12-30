import { createHash, randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { streamAttachment } from './client.js';
import type { JiraAttachment } from './types.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

/** Messages here must be safe to return without filesystem or network error details. */
export class EvidenceError extends Error {}

interface EvidenceConfig {
  root: string;
  maxBytes: number;
  directory: BigIntStats;
}

const sameEntry = async (path: string, expected: BigIntStats): Promise<boolean> => {
  const current = await lstat(path, { bigint: true });
  return expected.dev === current.dev && expected.ino === current.ino && !current.isSymbolicLink()
    && relative(path, await realpath(path)) === '';
};

export const evidenceConfig = async (): Promise<EvidenceConfig> => {
  const configured = process.env.JIRA_ATTACHMENT_ROOT;
  if (!configured) {
    throw new EvidenceError('Local downloads are disabled. Configure JIRA_ATTACHMENT_ROOT on the server.');
  }
  const limit = process.env.JIRA_ATTACHMENT_MAX_BYTES ?? String(DEFAULT_MAX_BYTES);
  const maxBytes = Number(limit);
  if (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(maxBytes)) {
    throw new EvidenceError('JIRA_ATTACHMENT_MAX_BYTES must be a positive integer byte count.');
  }

  const invalid = new EvidenceError('Use an existing private absolute directory outside the server package, without symlinks.');
  if (!isAbsolute(configured) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(configured))) {
    throw invalid;
  }
  const root = resolve(configured);
  const fromPackage = relative(PACKAGE_ROOT, root);
  if (root === parse(root).root || !(isAbsolute(fromPackage) || fromPackage.startsWith('..' + sep))) {
    throw invalid;
  }
  try {
    // Reject links and junctions in every component, even if a link points back inside the tree.
    const parts = [];
    for (let part = root; part !== dirname(part); part = dirname(part)) parts.push(part);
    for (const part of parts.reverse()) {
      if (!(await lstat(part)).isDirectory()) throw invalid;
    }
    const directory = await lstat(root, { bigint: true });
    if (process.platform !== 'win32' && (directory.mode & 0o077n)) throw invalid;
    if (relative(root, await realpath(root)) !== '') throw invalid;
    return { root, maxBytes, directory };
  } catch {
    throw invalid;
  }
};

/** Only server-generated names enter the filesystem. Never use Jira filenames as paths. */
export const saveEvidence = async (
  file: JiraAttachment,
  { root, maxBytes, directory }: EvidenceConfig
): Promise<{ path: string; size: number; sha256: string }> => {
  const path = join(root, `${randomUUID()}.bin`);
  const hash = createHash('sha256');
  const storageError = new EvidenceError('Could not save the attachment. Check evidence directory permissions and space.');
  // The issue lookup ran after configuration validation. Refuse a replaced directory.
  if (!await sameEntry(root, directory)) throw storageError;
  const output = await open(path, 'wx', 0o600).catch(() => { throw storageError; });
  let created: BigIntStats | undefined;
  try {
    let size: number;
    try {
      created = await output.stat({ bigint: true });
      if (!await sameEntry(path, created)) throw storageError;
      const result = await streamAttachment(file.content, maxBytes, {
        kind: 'binary', attachmentId: file.id,
      }, async chunk => {
        await output.writeFile(chunk).catch(() => { throw storageError; });
        hash.update(chunk);
      });
      size = result.size;
      if (size !== file.size) {
        throw new EvidenceError('Attachment size differs from Jira metadata. Download discarded.');
      }
    } finally {
      await output.close();
    }
    if (!await sameEntry(path, created)) throw storageError;
    return { path, size, sha256: hash.digest('hex') };
  } catch (err) {
    // Only unlink a file we successfully created, never a pre-existing collision.
    try {
      if (!created || !await sameEntry(path, created)) throw storageError;
      await unlink(path);
    } catch {
      throw new EvidenceError('Download failed and cleanup was incomplete. Check the evidence directory.');
    }
    throw err;
  }
};
