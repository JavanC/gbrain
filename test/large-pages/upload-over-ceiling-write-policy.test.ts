/**
 * Fork, JAV-256: an upload over the single-string ceiling (PAGE_MAX_BYTES, 24 MiB) into a source with an active
 * write policy is refused at commit, with a fix (split the page); a source without a policy is unchanged.
 *
 * 1. Protects: an agent cannot evade `write_policy.language_rules` by padding a page past 24 MiB, where the staged
 *    body is streamed and the gate never sees it. The refusal must not read the body back as one string
 *    (`stagedUploadWork.wholeTexts` stays 0, `streamed` stays 0) and must leave no page and no journal row.
 * 2. Fails when: the gate skips an over-ceiling staged body again, the refusal materializes the page, or a source
 *    with no policy starts refusing large uploads.
 * 3. Runs on PGLite. No embedding, no model calls.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import type { BrainEngine } from '../../src/core/engine.ts';
import type { GBrainConfig } from '../../src/core/config.ts';
import { PGLiteEngine } from '../../src/core/pglite-engine.ts';
import { operations, OperationError, type OperationContext } from '../../src/core/operations.ts';
import { stagedUploadWork } from '../../src/core/persistence/page-upload.ts';
import { __setWritePolicyOverrideForTests, parseWritePolicy } from '../../src/core/write-policy/index.ts';

const MiB = 1024 ** 2;
const PART_CHARS = 3_900_000;
const op = (name: string) => operations.find(o => o.name === name)!;
const hex = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const POLICY = parseWritePolicy({ contract_version: '1', language_rules: { body: 'english_first' } }, 'test')!;

/** ASCII only: the refusal must come from size under a policy, not from the content's language. */
function bigEnglish(bytes: number): string {
  const line = 'The launch review checklist ships first and pricing is revisited next week.\n\n';
  return `# Big page\n\n${line.repeat(Math.ceil(bytes / line.length))}End.`;
}

describe('write policy and uploads over the single-string ceiling (JAV-256)', () => {
  let engine: BrainEngine;
  let policyActive = true;
  const ctx = (): OperationContext => ({
    engine, config: {} as GBrainConfig, logger: { info() {}, warn() {}, error() {} }, dryRun: false, remote: true, sourceId: 'default',
    transport: 'http', inboundFrameBytes: 4 * MiB, auth: { token: 'fixture', clientId: 'policy-big', principal: { kind: 'oauth_client', id: 'policy-big' },
      scopes: ['read', 'write'], sourceId: 'default', allowedSources: ['default'] } } as unknown as OperationContext);
  const call = async (name: string, params: Record<string, unknown>) => await op(name).handler(ctx(), params) as Record<string, any>;
  const staged = async (text: string, slug: string) => {
    const session = await call('begin_page_upload', { slug, mode: 'create', total_bytes: Buffer.byteLength(text), sha256: hex(text), request_id: randomUUID() });
    for (let part = 0, at = 0; at < text.length; part++, at += PART_CHARS) {
      const piece = text.slice(at, at + PART_CHARS);
      await call('upload_page_part', { upload_id: session.upload_id, part, text: piece, part_sha256: hex(piece) });
    }
    return session.upload_id as string;
  };
  const commit = async (params: Record<string, unknown>) => {
    for (let attempt = 0; ; attempt++) {
      try { return await call('commit_page_upload', { ...params, wait_ms: 30_000 }); }
      catch (error) { if (!(error instanceof OperationError) || error.code !== 'write_pending' || attempt > 40) throw error; }
    }
  };
  const journalRows = async (slug: string) => (await engine.executeRaw<{ n: number }>(
    'SELECT count(*)::int AS n FROM persistence_requests WHERE slug = $1', [slug]))[0]!.n;

  beforeAll(async () => {
    engine = new PGLiteEngine();
    await engine.connect({});
    await engine.initSchema();
    await engine.executeRaw(`INSERT INTO oauth_clients(client_id,client_secret_hash,client_name,scope,source_id)
      VALUES('policy-big','fixture-hash','policy-client','read write','default') ON CONFLICT (client_id) DO NOTHING`);
    // The default write gate refuses a remote body over the ceiling at begin; turn it off so the commit-time gate is what is under test.
    await engine.executeRaw(`INSERT INTO config (key, value) VALUES ('write_gate.agent_mode', 'off') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    __setWritePolicyOverrideForTests(() => policyActive ? { status: 'active', policy: POLICY, path: '/tmp/gbrain.yml' } : { status: 'inactive', reason: 'no_gbrain_yml' });
  }, 120_000);
  afterAll(async () => { __setWritePolicyOverrideForTests(null); await engine.disconnect(); });

  test('with an active policy, an over-ceiling upload is refused with a fix, reads nothing whole, and writes nothing', async () => {
    policyActive = true;
    const slug = 'notes/policy-huge';
    const id = await staged(bigEnglish(25 * MiB), slug);
    const before = { ...stagedUploadWork };
    const response = await commit({ upload_id: id });

    expect({ error: response.error, written: response.written }).toEqual({ error: 'policy_upload_too_large', written: false });
    expect(String(response.suggestion)).toContain('Split the page');
    expect({ wholeTexts: stagedUploadWork.wholeTexts - before.wholeTexts, streamed: stagedUploadWork.streamed - before.streamed }).toEqual({ wholeTexts: 0, streamed: 0 });
    expect(await engine.readPageSnapshot(slug, { sourceId: 'default' })).toBeNull();
    expect(await journalRows(slug)).toBe(0);
  }, 600_000);

  test('with no policy, the same upload still commits segmented', async () => {
    policyActive = false;
    const slug = 'notes/nopolicy-huge';
    const id = await staged(bigEnglish(25 * MiB), slug);
    const receipt = await commit({ upload_id: id });
    expect({ state: receipt.state, error: receipt.error }).toEqual({ state: 'committed', error: undefined });
    const [row] = await engine.executeRaw<{ body_storage: string }>('SELECT body_storage FROM pages WHERE source_id = $1 AND slug = $2', ['default', slug]);
    expect(row!.body_storage).toBe('segmented');
  }, 600_000);
});
