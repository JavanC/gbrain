// Fork, JAV-248 part 2: the source write-policy LANGUAGE rule for append_page and edit_page.
//
// Both ops send a fragment, not a page, so the rule is judged on the MERGED page
// (the page as it would be stored after the change), never on the fragment: a
// Chinese paragraph appended to an English page passes while the page stays
// English-first, and an English page edited into Chinese does not.
//
// Only the language rule is applied. A page that already violated another part of
// the contract (a legacy page with missing frontmatter) must stay appendable, so
// every other violation is ignored here. Scope and exempt slugs are honored
// because the check runs through the same validator as put_page.
import type { OperationContext } from '../operations.ts';
import { serializePageToMarkdown } from '../markdown.ts';
import { PAGE_MAX_BYTES } from '../page-size-policy.ts';
import { isSegmentedPage } from '../page-body/page-shape.ts';
import { isStagingBodyRef, stagedUploadText } from '../persistence/page-upload.ts';
import type { PageSnapshot } from '../engine.ts';
import { loadWritePolicyForSource } from './load.ts';
import { runMutationWritePolicy, WritePolicyRefusal } from './mutation-gate.ts';
import type { PolicyViolation } from './index.ts';

const LANGUAGE_CODE = 'body_language_not_english_first';

/** Judge the merged page's language. Throws WritePolicyRefusal on a violation (or an unloadable policy: fail closed). */
async function judgeMergedLanguage(ctx: OperationContext, input: { sourceId: string; slug: string; content: string; bypass?: unknown }): Promise<void> {
  const outcome = await runMutationWritePolicy(ctx, { sourceId: input.sourceId, slug: input.slug, content: input.content, bypass: input.bypass });
  const rejection = outcome.rejection;
  if (!rejection) return;
  if (rejection.error !== 'policy_violation') throw new WritePolicyRefusal(rejection);
  const language = (rejection.violations as PolicyViolation[]).filter(v => v.code === LANGUAGE_CODE && v.severity === 'error');
  if (!language.length) return;
  throw new WritePolicyRefusal({ ...rejection, violations: language,
    suggestion: 'Nothing was written. The language rule is measured on the page as it would be AFTER this change, not on the text you sent. Write the compiled truth in English, or put the other language in aliases, search phrases or the timeline.' });
}

/** A page the gate cannot read whole (stored segmented, or a staged body over the ceiling) is refused while a policy is active. */
async function refuseUnjudgeable(ctx: OperationContext, input: { sourceId: string; slug: string; why: string; bypass?: unknown }): Promise<void> {
  if (ctx.remote === false && input.bypass === true) return;
  if ((await loadWritePolicyForSource(ctx.engine, input.sourceId)).status === 'inactive') return;
  throw new WritePolicyRefusal({ error: 'policy_page_too_large', slug: input.slug, written: false, source_id: input.sourceId,
    message: `source "${input.sourceId}" has a write policy, and ${input.why}, so the policy cannot check the page as it would be after this change.`,
    suggestion: `Nothing was written. Keep pages under ${PAGE_MAX_BYTES} bytes in a source with a write policy: split the page.` });
}

/** edit_page: `merged` is the canonical content applyPageEdits produced; null when the page is stored segmented. */
export async function gateEditedPageLanguage(ctx: OperationContext, input: { sourceId: string; slug: string; merged: string | null; bypass?: unknown }): Promise<void> {
  if (input.merged === null) {
    return refuseUnjudgeable(ctx, { sourceId: input.sourceId, slug: input.slug, why: 'the page is stored in segments', bypass: input.bypass });
  }
  await judgeMergedLanguage(ctx, { sourceId: input.sourceId, slug: input.slug, content: input.merged, bypass: input.bypass });
}

/** append_page (inline `text`, or a staged `body_ref`): the page with the text added to the region it targets. */
export async function gateAppendedPageLanguage(ctx: OperationContext, input: {
  sourceId: string; slug: string; snapshot: PageSnapshot; params: Record<string, unknown>; bypass?: unknown;
}): Promise<void> {
  const { sourceId, slug, snapshot, params, bypass } = input;
  if (isSegmentedPage(snapshot.page)) {
    return refuseUnjudgeable(ctx, { sourceId, slug, why: 'the page is stored in segments', bypass });
  }
  let text = typeof params.text === 'string' ? params.text : undefined;
  if (text === undefined && isStagingBodyRef(params.body_ref)) {
    if (params.body_ref.bytes > PAGE_MAX_BYTES) {
      return refuseUnjudgeable(ctx, { sourceId, slug, why: `the staged text is ${params.body_ref.bytes} bytes`, bypass });
    }
    text = (await stagedUploadText(ctx.engine, params.body_ref)) ?? undefined; // gone: admission refuses it with its own error
  }
  if (text === undefined) return;
  const page = snapshot.page;
  const truth = page.compiled_truth ?? '', timeline = page.timeline ?? '';
  const region = params.region === 'truth' || params.region === 'timeline' ? params.region : timeline ? 'timeline' : 'truth';
  const merged = serializePageToMarkdown({ ...page,
    compiled_truth: region === 'truth' ? `${truth}\n${text}` : truth,
    timeline: region === 'timeline' ? `${timeline}\n${text}` : timeline }, snapshot.tags);
  await judgeMergedLanguage(ctx, { sourceId, slug, content: merged, bypass });
}
