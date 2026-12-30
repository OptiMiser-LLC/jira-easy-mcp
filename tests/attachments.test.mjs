import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAttachmentTools } from '../dist/tools/attachments.js';

const base = 'https://jira.invalid/context';
const args = { issueKey: 'ABC-123', attachmentId: '42' };
const plan = '# Sample plan\r\n- Check café logs ✓\r\n';
const limit = 256 * 1024;
const attachment = {
  id: '42', filename: 'plan.md', mimeType: 'text/markdown',
  size: Buffer.byteLength(plan), content: base + '/secure/attachment/42/plan.md',
};
const tool = 'jira_get_attachment_text';
const server = new McpServer({ name: 'test-server', version: '1' });
const client = new Client({ name: 'test-client', version: '1' });
const originalFetch = globalThis.fetch;
const originalError = console.error;
const auth = 'Basic ' + Buffer.from('reader:synthetic-password').toString('base64');
let logs = '';
let requests = [];

before(async () => {
  Object.assign(process.env, {
    JIRA_BASE_URL: base, JIRA_USERNAME: 'reader', JIRA_PASSWORD: 'synthetic-password',
    JIRA_PROJECTS_FILTER: 'ABC', JIRA_RETRY_COUNT: '0', JIRA_LOG_LEVEL: 'DEBUG',
    JIRA_SSL_VERIFY: 'true', JIRA_TIMEOUT: '3000',
  });
  console.error = line => { logs += line; };
  globalThis.fetch = async () => { throw new Error('Unexpected request'); };
  registerAttachmentTools(server);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
});

after(async () => {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  await client.close();
  await server.close();
  assert.ok(!logs.includes(auth));
  assert.doesNotMatch(logs, /synthetic-password|private-detail|Sample plan|binary-marker/);
});

async function call({ input = args, file = {}, key = args.issueKey, issue, download, name = tool } = {}) {
  requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), ...options });
    if (requests.length === 1) {
      if (typeof issue === 'function') return issue();
      return issue ?? Response.json({ key, fields: { attachment: [{ ...attachment, ...file }] } });
    }
    if (download instanceof Error) throw download;
    return download ?? new Response(plan, { headers: { 'Content-Type': 'text/markdown; charset=UTF-8' } });
  };
  return client.callTool({ name, arguments: input });
}

async function fails(options, pattern, requestCount) {
  const result = await call(options);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, pattern);
  assert.doesNotMatch(JSON.stringify(result), /private-detail|synthetic-password|Sample plan/);
  assert.equal(requests.length, requestCount);
}

test('MCP client discovers the read-only tool and reads the exact plan without a browser', async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.find(t => t.name === tool).annotations.readOnlyHint, true);
  const result = await call();
  assert.deepEqual(result.content, [{ type: 'text', text: plan }]);
  assert.deepEqual(requests.map(r => r.url), [
    base + '/rest/api/2/issue/ABC-123?fields=attachment', attachment.content,
  ]);
  for (const request of requests) {
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.Authorization, auth);
  }
});

test('returns plain text, JSON and logs as text, including generic Jira MIME types', async () => {
  for (const [filename, mimeType, text] of [
    ['a.txt', 'text/plain', 'a\tb'], ['a.json', 'application/json', '{"ok": true}'],
    ['A.LOG', 'application/octet-stream', 'INFO: done\n'],
  ]) {
    const download = new Response(Buffer.from('\uFEFF' + text), { headers: { 'Content-Type': mimeType } });
    const result = await call({ file: { filename, mimeType }, download });
    assert.deepEqual(result.content, [{ type: 'text', text }]);
  }
});

test('rejects invalid inputs, excluded projects, moved issues and unrelated IDs before download', async () => {
  await fails({ input: { ...args, issueKey: '../ABC-123' } }, /invalid/i, 0);
  await fails({ input: { ...args, attachmentId: '42/other' } }, /invalid/i, 0);
  await fails({ input: { ...args, issueKey: 'OTHER-1' } }, /unauthorized/i, 0);
  await fails({ key: 'OTHER-1' }, /unavailable/i, 1);
  await fails({ file: { id: '43' } }, /unavailable/i, 1);
});

test('requires the configured origin, context and matching attachment path', async () => {
  for (const content of [
    'https://other.invalid/context/secure/attachment/42/a.txt',
    '/secure/attachment/42/a.txt', base + '/rest/api/2/issue/42',
    base + '/secure/attachment/43/a.txt', attachment.content + '?token=private-detail',
    base + '/secure/attachment/42/x%2f..%2f43%2fa.txt',
  ]) {
    await fails({ file: { content } }, /unavailable/i, 1);
  }
});

test('sanitizes issue, download and transport failures', async () => {
  for (const status of [401, 403, 404, 500, 302]) {
    const message = [401, 403].includes(status) ? /unauthorized/i : /unavailable/i;
    const response = () => new Response('private-detail', { status });
    await fails({ issue: response() }, message, 1);
    await fails({ download: response() }, message, 2);
  }
  await fails({ download: new TypeError('private-detail') }, /unavailable/i, 2);
  await fails({ download: new Response(null, { status: 204 }) }, /unavailable/i, 2);
});

test('accepts the byte limit and enforces metadata, header and streamed sizes independently', async () => {
  const exact = 'é'.repeat(limit / 2);
  const result = await call({ file: { size: limit }, download: new Response(exact) });
  assert.equal(result.content[0].text.length, exact.length);
  await fails({ file: { size: limit + 1 } }, /256 KiB/, 1);
  await fails({ download: new Response('x', { headers: { 'Content-Length': String(limit + 1) } }) }, /256 KiB/, 2);
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(exact));
      controller.enqueue(Buffer.from('x'));
    },
    cancel() { cancelled = true; },
  });
  await fails({ download: new Response(stream) }, /256 KiB/, 2);
  assert.equal(cancelled, true);
});

test('rejects binary content, unexpected types and unsupported encodings', async () => {
  await fails({ file: { filename: 'binary.zip' } }, /unsupported/i, 1);
  await fails({ file: { mimeType: 'image/png' } }, /unsupported/i, 1);
  for (const type of ['text/html', 'application/pdf', 'text/plain; charset=iso-8859-1']) {
    await fails({ download: new Response(plan, { headers: { 'Content-Type': type } }) }, /unsupported/i, 2);
  }
  for (const body of [Buffer.from([0xc3, 0x28]), 'a\0b', '\x1b[31m', '%PDF-1.7']) {
    await fails({ download: new Response(body) }, /binary/i, 2);
  }
});

test('image retrieval still sends image Accept and returns inline base64', async () => {
  const bytes = Buffer.from([137, 80, 78, 71]);
  const result = await call({
    name: 'jira_get_issue_images',
    file: { filename: 'a.png', mimeType: 'image/png', content: base + '/secure/attachment/42/a.png' },
    download: new Response(bytes, { headers: { 'Content-Type': 'image/png' } }),
  });
  assert.equal(requests[1].headers.Accept, 'image/*');
  assert.deepEqual(result.content[1], { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') });
});

const binary = 'jira_download_attachment';
const binaryFails = (options, pattern, count) => fails({ name: binary, ...options }, pattern, count);

async function evidenceRoot(t) {
  const scratch = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'jira-attachment-'));
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const root = join(scratch, 'evidence');
  await fs.mkdir(root, { mode: 0o700 });
  process.env.JIRA_ATTACHMENT_ROOT = root;
  delete process.env.JIRA_ATTACHMENT_MAX_BYTES;
  return root;
}

test('binary downloads require an opt-in, private, existing directory and valid byte limit', async t => {
  const root = await evidenceRoot(t);
  delete process.env.JIRA_ATTACHMENT_ROOT;
  await binaryFails({}, /disabled/, 0);
  for (const path of ['relative', join(root, 'missing'), fileURLToPath(new URL('../dist/', import.meta.url))]) {
    process.env.JIRA_ATTACHMENT_ROOT = path;
    await binaryFails({}, /directory/, 0);
  }
  process.env.JIRA_ATTACHMENT_ROOT = root;
  for (const limit of ['0', '-1', '1.5', '123abc', '9007199254740992']) {
    process.env.JIRA_ATTACHMENT_MAX_BYTES = limit;
    await binaryFails({}, /positive integer/, 0);
  }
});

test('MCP returns only provenance and checksum for synthetic XLS, XLSX, PDF and arbitrary bytes', async t => {
  const root = await evidenceRoot(t);
  const { tools } = await client.listTools();
  const description = tools.find(item => item.name === binary);
  assert.deepEqual(Object.keys(description.inputSchema.properties).sort(), ['attachmentId', 'issueKey']);
  assert.equal(description.annotations.readOnlyHint, false);
  const paths = new Set();
  for (const [filename, prefix] of [
    ['sample.xls', 'd0cf11e0a1b11ae1'], ['sample.xlsx', '504b0304'],
    ['sample.pdf', '255044462d312e37'], ['../bad\\name.exe:stream', '00ff01'],
  ]) {
    const bytes = Buffer.concat([Buffer.from(prefix, 'hex'), Buffer.from('binary-marker')]);
    const content = base + '/secure/attachment/42/' + (filename.startsWith('sample.') ? filename : 'opaque');
    const file = { filename, content, mimeType: 'application/octet-stream', size: bytes.length };
    const download = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 3));
        controller.enqueue(bytes.subarray(3));
        controller.close();
      },
    }));
    const result = await call({ name: binary, file, download });
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, 'text');
    const metadata = JSON.parse(result.content[0].text);
    assert.deepEqual(metadata, {
      ...args, path: metadata.path, size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    });
    assert.equal(dirname(metadata.path), root);
    assert.match(basename(metadata.path), /^[a-f0-9-]{36}\.bin$/);
    assert.deepEqual(await fs.readFile(metadata.path), bytes);
    if (process.platform !== 'win32') assert.equal((await fs.stat(metadata.path)).mode & 0o777, 0o600);
    paths.add(metadata.path);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, content);
    for (const request of requests) {
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.Authorization, auth);
      assert.equal(request.redirect, 'manual');
    }
  }
  assert.equal(paths.size, 4);
});

test('client-supplied paths never choose a destination', async t => {
  const root = await evidenceRoot(t);
  const outside = join(dirname(root), 'outside.bin');
  await fs.writeFile(outside, 'untouched');
  const result = await call({ name: binary, input: { ...args, path: outside, filename: '../outside.bin' } });
  // The SDK strips unknown keys or rejects them before calling the tool.
  if (!result.isError) assert.equal(dirname(JSON.parse(result.content[0].text).path), root);
  assert.equal(await fs.readFile(outside, 'utf8'), 'untouched');
});

test('binary reads enforce project, membership, download origin and access checks', async t => {
  const root = await evidenceRoot(t);
  await binaryFails({ input: { ...args, issueKey: 'OTHER-1' } }, /unauthorized/i, 0);
  await binaryFails({ input: { ...args, attachmentId: '../42' } }, /invalid/i, 0);
  await binaryFails({ key: 'OTHER-1' }, /unavailable/i, 1);
  await binaryFails({ file: { id: '41' } }, /unavailable/i, 1);
  for (const content of ['https://other.invalid/42', base + '/secure/attachment/41/a', attachment.content + '?private-detail']) {
    await binaryFails({ file: { content } }, /unavailable/i, 1);
  }
  for (const status of [302, 401, 403, 404, 500]) {
    const response = () => new Response('private-detail', { status });
    const pattern = status === 401 || status === 403 ? /unauthorized/i : /unavailable/i;
    await binaryFails({ issue: response() }, pattern, 1);
    await binaryFails({ download: response() }, pattern, 2);
  }
  assert.deepEqual(await fs.readdir(root), []);
});

test('binary size limits apply before and during transfer, leaving no failed outputs', async t => {
  const root = await evidenceRoot(t);
  await binaryFails({ file: { size: 25 * 1024 * 1024 + 1 } }, /limit/, 1);
  await binaryFails({ file: { size: null } }, /size unavailable/, 1);
  process.env.JIRA_ATTACHMENT_MAX_BYTES = '4';
  const file = { size: 4 };
  await binaryFails({ file, download: new Response('aaa') }, /differs/, 2);
  await binaryFails({ file, download: new Response('a', { headers: { 'Content-Length': '5' } }) }, /limit/, 2);
  for (const fail of [true, false]) {
    let first = true;
    const stream = new ReadableStream({
      pull(controller) {
        if (first) controller.enqueue(Buffer.from('1234'));
        else if (fail) controller.error(new Error('private-detail'));
        else controller.enqueue(Buffer.from('5'));
        first = false;
      },
    });
    await binaryFails({ file, download: new Response(stream) }, fail ? /unavailable/ : /limit/, 2);
  }
  assert.deepEqual(await fs.readdir(root), []);
  const result = await call({ name: binary, file, download: new Response('1234') });
  assert.equal(JSON.parse(result.content[0].text).size, 4);
});

test('refuses linked directories and replacement during Jira issue lookup', async t => {
  const root = await evidenceRoot(t);
  const link = join(dirname(root), 'link');
  await fs.symlink(root, link, 'junction');
  process.env.JIRA_ATTACHMENT_ROOT = link;
  await binaryFails({}, /directory/, 0);
  await fs.mkdir(join(root, 'nested'), { mode: 0o700 });
  process.env.JIRA_ATTACHMENT_ROOT = join(link, 'nested');
  await binaryFails({}, /directory/, 0);
  await fs.rmdir(join(root, 'nested'));
  process.env.JIRA_ATTACHMENT_ROOT = root;
  const moved = root + '-moved';
  await binaryFails({ issue: async () => {
    await fs.rename(root, moved);
    await fs.symlink(moved, root, 'junction');
    return Response.json({ key: args.issueKey, fields: { attachment: [attachment] } });
  } }, /permissions/, 1);
  assert.deepEqual(await fs.readdir(moved), []);
});

test('exclusive creation preserves existing files and handles permission failures safely', async t => {
  const root = await evidenceRoot(t);
  const id = crypto.randomUUID();
  const existing = join(root, id + '.bin');
  await fs.writeFile(existing, 'unchanged');
  const uuid = crypto.randomUUID;
  const open = fs.open;
  try {
    crypto.randomUUID = () => id;
    syncBuiltinESMExports();
    await binaryFails({}, /permissions/, 1);
    fs.open = async () => { throw Object.assign(new Error('private-detail'), { code: 'EACCES' }); };
    syncBuiltinESMExports();
    await binaryFails({}, /permissions/, 1);
  } finally {
    crypto.randomUUID = uuid;
    fs.open = open;
    syncBuiltinESMExports();
  }
  assert.equal(await fs.readFile(existing, 'utf8'), 'unchanged');
});
