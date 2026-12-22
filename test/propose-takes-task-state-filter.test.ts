/**
 * `dream.propose_takes.exclude_task_state` (opt-in): the extractor is told not
 * to propose sentences that only report the state of one task. Default prompts
 * are unchanged, and the prompt version stays the same so turning the key on
 * never rescans (or re-bills) pages that were already processed.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  defaultExtractor,
  runPhaseProposeTakes,
  EXTRACT_TAKES_ATTRIBUTION_RULES,
  EXTRACT_TAKES_TASK_STATE_RULES,
  PROPOSE_TAKES_PROMPT_VERSION,
} from '../src/core/cycle/propose-takes.ts';
import { __setChatTransportForTests, configureGateway, resetGateway, type ChatOpts } from '../src/core/ai/gateway.ts';
import type { OperationContext } from '../src/core/operations.ts';
import type { BrainEngine } from '../src/core/engine.ts';

const prompts: string[] = [];

beforeEach(() => {
  prompts.length = 0;
  configureGateway({ chat_model: 'anthropic:claude-sonnet-4-6', env: { ANTHROPIC_API_KEY: 'sk-test' } } as never);
  __setChatTransportForTests(async (o: ChatOpts) => {
    prompts.push(String(o.messages?.[0]?.content ?? ''));
    return { text: '[]', blocks: [{ type: 'text', text: '[]' }], stopReason: 'end',
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, model: o.model ?? 'x', providerId: 'anthropic' };
  });
});

afterEach(() => {
  __setChatTransportForTests(null);
  resetGateway();
});

const input = { pagePath: 'projects/x', pageBody: 'Some prose.', existingTakes: [] };

/** Runs the phase over one page and returns the prompt_version of its idempotency lookup. */
async function runPhase(config: Record<string, string>): Promise<unknown> {
  let version: unknown;
  const engine = {
    kind: 'pglite',
    async getConfig(key: string) {
      return config[key] ?? null;
    },
    async executeRaw(sql: string, params?: unknown[]) {
      if (sql.includes('FROM persistence_brain')) return [{ enabled: false }];
      if (sql.includes('SELECT slug, source_id, compiled_truth')) {
        return [{ slug: 'projects/x', source_id: 'default', compiled_truth: 'Some prose worth judging.' }];
      }
      if (sql.includes('SELECT id FROM take_proposals')) version = params?.[3];
      return [];
    },
  } as unknown as BrainEngine;
  const ctx: OperationContext = {
    engine,
    config: {} as never,
    logger: { info() {}, warn() {}, error() {} } as never,
    dryRun: false,
    remote: false,
    sourceId: 'default',
  };
  await runPhaseProposeTakes(ctx, {});
  return version;
}

describe('task-state filter is opt-in', () => {
  test('the extractor adds the rules only when enabled', async () => {
    await defaultExtractor(input);
    await defaultExtractor({ ...input, excludeTaskState: true });
    expect(prompts[0]).not.toContain(EXTRACT_TAKES_TASK_STATE_RULES.trim());
    expect(prompts[1]).toContain(EXTRACT_TAKES_TASK_STATE_RULES.trim());
  });

  test('it composes with the attribution rules', async () => {
    await defaultExtractor({ ...input, excludeTaskState: true, attributionRules: true });
    expect(prompts[0]).toContain(EXTRACT_TAKES_TASK_STATE_RULES.trim());
    expect(prompts[0]).toContain(EXTRACT_TAKES_ATTRIBUTION_RULES.trim());
  });

  test('the phase reads the config key and keeps the same prompt version', async () => {
    const off = await runPhase({});
    const on = await runPhase({ 'dream.propose_takes.exclude_task_state': 'true' });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain(EXTRACT_TAKES_TASK_STATE_RULES.trim());
    expect(prompts[1]).toContain(EXTRACT_TAKES_TASK_STATE_RULES.trim());
    expect(off).toBe(PROPOSE_TAKES_PROMPT_VERSION);
    expect(on).toBe(PROPOSE_TAKES_PROMPT_VERSION);
  });
});
