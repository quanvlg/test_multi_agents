import { canonicalize } from '@mac/domain';
import { sha256Hex } from '@mac/platform';
import type { Sql } from '@mac/platform';
import type { Tx } from './claim.js';
import { ackDelivered, appendDomainEvent, leaseDue, nackFailed, type LeasedEvent } from './outbox.js';

/**
 * Git Integration (spec §8.3, INV08, T26, T28). Chỉ ghi DB trong transaction; mọi lệnh gọi Git nằm ngoài.
 * Dedupe: `external_intent_key` là UNIQUE trong DB. Đối soát: tìm PR theo marker trước khi tạo.
 */

export const PR_REQUESTED = 'integration.pr_requested';

export interface GitPort {
  /** Tên nhánh xác định từ khóa ý định. Đảm bảo nhánh trỏ tới `sha` (tạo nếu chưa có). */
  ensureBranch(name: string, sha: string): Promise<void>;
  /** PR có head là `head` và body chứa `marker`, hoặc null. */
  findPr(input: { head: string; marker: string }): Promise<{ number: string } | null>;
  createPr(input: { title: string; head: string; base: string; body: string }): Promise<{ number: string }>;
}

export function branchFor(intentKey: string): string {
  return `agent/${intentKey.slice(0, 16)}`;
}

/** Khóa ý định ổn định: cùng handoff, cùng result và cùng nhánh đích thì cùng một khóa. */
export function intentKeyFor(r: {
  taskId: string;
  handoffId: string;
  resultDigest: string;
  targetBranch: string;
}): string {
  return sha256Hex(
    canonicalize({ task: r.taskId, handoff: r.handoffId, result: r.resultDigest, target: r.targetBranch }),
  );
}

export function markerFor(intentKey: string): string {
  return `<!-- mac-intent:${intentKey} -->`;
}

/** Xếp hàng tích hợp: một run cho mỗi khóa ý định, một sự kiện outbox khi tạo mới. */
export async function queueIntegration(
  tx: Tx,
  r: {
    projectId: string;
    taskId: string;
    handoffId: string;
    resultDigest: string;
    headCommit: string;
    targetBranch: string;
    now: Date;
  },
): Promise<{ runId: string; created: boolean }> {
  const key = intentKeyFor(r);
  const runId = crypto.randomUUID();
  const inserted = await tx<{ id: string }[]>`
    insert into integration_runs (id, project_id, task_id, handoff_id, result_digest, external_intent_key,
                                  head_commit, target_branch, state, updated_at)
    values (${runId}, ${r.projectId}, ${r.taskId}, ${r.handoffId}, ${r.resultDigest}, ${key},
            ${r.headCommit}, ${r.targetBranch}, 'queued', ${r.now})
    on conflict (external_intent_key) do nothing
    returning id`;
  if (inserted.length === 0) {
    const [existing] = await tx<{ id: string }[]>`select id from integration_runs where external_intent_key = ${key}`;
    return { runId: existing?.id ?? '', created: false };
  }
  await appendDomainEvent(tx, {
    projectId: r.projectId,
    taskId: r.taskId,
    type: PR_REQUESTED,
    payload: { runId, intentKey: key, headCommit: r.headCommit, targetBranch: r.targetBranch },
    now: r.now,
  });
  return { runId, created: true };
}

interface PrPayload {
  runId: string;
  intentKey: string;
  headCommit: string;
  targetBranch: string;
}

/** Mô phỏng crash của tiến trình consumer, không phải lỗi nghiệp vụ: không nack, để lease hết hạn. */
export class SimulatedCrash extends Error {
  override readonly name = 'SimulatedCrash';
}

/** Đối soát rồi mới tạo: nếu PR với marker đã tồn tại (ví dụ lần trước bị timeout hoặc crash) thì không tạo thêm. */
async function openOrReconcile(port: GitPort, p: PrPayload): Promise<{ number: string; created: boolean }> {
  const marker = markerFor(p.intentKey);
  const head = branchFor(p.intentKey);
  const found = await port.findPr({ head, marker });
  if (found) return { number: found.number, created: false };
  await port.ensureBranch(head, p.headCommit);
  const pr = await port.createPr({
    title: `integration ${p.intentKey.slice(0, 12)}`,
    head,
    base: p.targetBranch,
    body: marker,
  });
  return { number: pr.number, created: true };
}

export interface ConsumeOptions {
  now: Date;
  visibilityMs: number;
  limit?: number;
  /** Chỉ dùng trong test: ném SimulatedCrash giữa lúc gọi Git và lúc ack. */
  beforeAck?: (ev: LeasedEvent) => void;
}

/** Một lượt consumer: thuê, gọi Git ngoài transaction, rồi ghi kết quả và ack. Trả số sự kiện đã xử lý. */
export async function consumeOnce(
  db: Sql,
  port: GitPort,
  o: ConsumeOptions,
): Promise<{ delivered: number; failed: number }> {
  const leased = await db.begin((tx) =>
    leaseDue(tx, { now: o.now, visibilityMs: o.visibilityMs, types: [PR_REQUESTED], limit: o.limit ?? 10 }),
  );
  let delivered = 0;
  let failed = 0;
  for (const ev of leased) {
    const p = ev.payload as PrPayload;
    let pr: { number: string; created: boolean };
    try {
      pr = await openOrReconcile(port, p);
    } catch (e) {
      // Lỗi từ Git (kể cả timeout sau khi PR đã được tạo): nack để thử lại, lần sau sẽ đối soát.
      await db.begin((tx) =>
        nackFailed(tx, { eventId: ev.eventId, attempt: ev.attempt, now: o.now, errorCode: codeOf(e) }),
      );
      failed++;
      continue;
    }
    o.beforeAck?.(ev); // có thể ném SimulatedCrash; khi đó không nack, như một tiến trình đã chết
    await db.begin(async (tx) => {
      await tx`
        update integration_runs set pr_number = coalesce(pr_number, ${pr.number}),
          state = case when state = 'queued' then 'pr_opened' else state end, updated_at = ${o.now}
        where external_intent_key = ${p.intentKey}`;
      await ackDelivered(tx, ev.eventId, ev.attempt, o.now);
    });
    delivered++;
  }
  return { delivered, failed };
}

function codeOf(e: unknown): string {
  return e instanceof Error ? e.name.slice(0, 64) : 'unknown';
}
