/**
 * Fork, JAV-248 part 2: the source write-policy language rule covers append_page and edit_page, measured on the
 * MERGED page (the page as it would be stored), not on the fragment.
 *
 * 1. Protects: an agent cannot put Chinese into a policy source's compiled truth by appending or editing it in
 *    piece by piece. A fragment that is wholly Chinese but leaves the merged page English-first still passes (the
 *    rule is about the page); a timeline append never counts (the rule excludes the timeline).
 * 2. Fails when: append_page / edit_page / the staged append of commit_page_upload stop passing `writePolicy`, the
 *    gate measures the fragment instead of the merged page, or a source with no policy starts refusing.
 * 3. Only the language rule runs here. A legacy page that breaks another contract rule stays appendable.
 * 4. Runs on PGLite. No embedding, no model calls.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import type { BrainEngine } from '../src/core/engine.ts';
import type { GBrainConfig } from '../src/core/config.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { operations, OperationError, type OperationContext } from '../src/core/operations.ts';
import { __setWritePolicyOverrideForTests, parseWritePolicy } from '../src/core/write-policy/index.ts';

const op = (name: string) => operations.find(o => o.name === name)!;
const hex = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const POLICY = parseWritePolicy({ contract_version: '1', language_rules: { body: 'english_first' } }, 'test')!;

const CJK = '這一整段都是中文內容，完全沒有英文的部分，所以會被政策拒絕。';
const SHORT_EN = '---\ntitle: X\ntype: note\n---\n\nEnglish.\n';
const LONG_EN = `---\ntitle: X\ntype: note\n---\n\n${'This page is written in plain English and keeps its compiled truth English-first. '.repeat(40)}UNIQUE-ANCHOR\n`;

describe('write policy gates append_page and edit_page on the merged page (JAV-248 part 2)', () => {
  let engine: BrainEngine;
  let ctx: OperationContext;
  let policyActive = true;
  let n = 0;

  const call = async (name: string, params: Record<string, unknown>) => await op(name).handler(ctx, params) as Record<string, any>;
  const create = async (content: string) => {
    const slug = `notes/ae-${++n}`;
    const res = await call('put_page', { slug, content, request_id: randomUUID(), wait_ms: 30_000 });
    expect(res.error).toBeUndefined();
    return slug;
  };
  const revisionOf = async (slug: string) => (await engine.readPageSnapshot(slug, { sourceId: 'default' }))!.revision;
  const truthOf = async (slug: string) => (await engine.readPageSnapshot(slug, { sourceId: 'default' }))!.page.compiled_truth as string;
  const append = (slug: string, text: string, over: Record<string, unknown> = {}) =>
    call('append_page', { slug, text, request_id: randomUUID(), wait_ms: 30_000, ...over });
  const edit = async (slug: string, old_text: string, new_text: string) =>
    call('edit_page', { slug, edits: [{ old_text, new_text }], expected_revision: await revisionOf(slug), request_id: randomUUID(), wait_ms: 30_000 });
  const journalRows = async (slug: string, operation: string) => (await engine.executeRaw<{ n: number }>(
    'SELECT count(*)::int AS n FROM persistence_requests WHERE slug = $1 AND operation = $2', [slug, operation]))[0]!.n;

  beforeAll(async () => {
    engine = new PGLiteEngine();
    await engine.connect({});
    await engine.initSchema();
    await engine.executeRaw(`INSERT INTO oauth_clients(client_id,client_secret_hash,client_name,scope,source_id)
      VALUES('ae-a','fixture-hash','ae-client','read write','default') ON CONFLICT (client_id) DO NOTHING`);
    __setWritePolicyOverrideForTests(() => policyActive ? { status: 'active', policy: POLICY, path: '/tmp/gbrain.yml' } : { status: 'inactive', reason: 'no_gbrain_yml' });
    ctx = {
      engine, config: {} as GBrainConfig, logger: { info() {}, warn() {}, error() {} }, dryRun: false, remote: true,
      sourceId: 'default', transport: 'http', inboundFrameBytes: 1024 ** 2,
      auth: { token: 'fixture', clientId: 'ae-a', principal: { kind: 'oauth_client', id: 'ae-a' },
        scopes: ['read', 'write'], sourceId: 'default', allowedSources: ['default'] },
    } as unknown as OperationContext;
  }, 120_000);
  afterAll(async () => { __setWritePolicyOverrideForTests(null); await engine.disconnect(); });

  test('append_page: a Chinese append that makes the merged page Chinese is refused and nothing is written', async () => {
    policyActive = true;
    const slug = await create(SHORT_EN);
    const before = await truthOf(slug);
    const res = await append(slug, CJK.repeat(3));
    expect({ error: res.error, written: res.written }).toEqual({ error: 'policy_violation', written: false });
    expect((res.violations as Array<{ code: string }>).map(v => v.code)).toEqual(['body_language_not_english_first']);
    expect(await truthOf(slug)).toBe(before);
    expect(await journalRows(slug, 'append_page')).toBe(0);
  });

  test('append_page: a wholly Chinese fragment passes while the merged page stays English-first (measured on the page, not the fragment)', async () => {
    policyActive = true;
    const slug = await create(LONG_EN);
    const res = await append(slug, CJK);
    expect(res.error).toBeUndefined();
    expect(await truthOf(slug)).toContain(CJK);
  });

  test('append_page: an English append passes', async () => {
    policyActive = true;
    const slug = await create(SHORT_EN);
    expect((await append(slug, 'More English.')).error).toBeUndefined();
  });

  test('append_page: Chinese in the timeline region never counts', async () => {
    policyActive = true;
    const slug = await create(`${SHORT_EN}\n## Timeline\n\n- 2026-01-01: English entry\n`);
    const res = await append(slug, `- 2026-01-02: ${CJK.repeat(5)}`, { region: 'timeline' });
    expect(res.error).toBeUndefined();
  });

  test('append_page: with no policy the same Chinese append commits', async () => {
    policyActive = false;
    const slug = await create(SHORT_EN);
    expect((await append(slug, CJK.repeat(3))).error).toBeUndefined();
  });

  test('append through an upload session (commit_page_upload mode append) is gated too', async () => {
    policyActive = true;
    const slug = await create(SHORT_EN);
    const text = CJK.repeat(3);
    const begun = await call('begin_page_upload', { slug, mode: 'append', total_bytes: Buffer.byteLength(text), sha256: hex(text), request_id: randomUUID() });
    await call('upload_page_part', { upload_id: begun.upload_id, part: 0, text, part_sha256: hex(text) });
    const res = await call('commit_page_upload', { upload_id: begun.upload_id, request_id: randomUUID(), wait_ms: 30_000 });
    expect({ error: res.error, written: res.written }).toEqual({ error: 'policy_violation', written: false });
    expect(await truthOf(slug)).not.toContain('這');
  });

  test('edit_page: an edit that turns the page Chinese is refused and the page is untouched', async () => {
    policyActive = true;
    const slug = await create(SHORT_EN);
    const before = await truthOf(slug);
    const res = await edit(slug, 'English.', CJK.repeat(3));
    expect({ error: res.error, written: res.written }).toEqual({ error: 'policy_violation', written: false });
    expect(await truthOf(slug)).toBe(before);
    expect(await journalRows(slug, 'edit_page')).toBe(0);
  });

  test('edit_page: a small Chinese edit inside a long English page passes', async () => {
    policyActive = true;
    const slug = await create(LONG_EN);
    const res = await edit(slug, 'UNIQUE-ANCHOR', `UNIQUE-ANCHOR ${CJK}`);
    expect(res.error).toBeUndefined();
  });

  test('edit_page: with no policy the same edit commits', async () => {
    policyActive = false;
    const slug = await create(SHORT_EN);
    expect((await edit(slug, 'English.', CJK.repeat(3))).error).toBeUndefined();
  });
});
