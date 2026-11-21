import { claimNext, type ClaimResult, type Tx } from '../../src/claim.js';
import {
  advanceAttempt,
  confirmCancel,
  handoff,
  renewLease,
  requestCancel,
  type Fence,
  type OpResult,
} from '../../src/lifecycle.js';
import { claimParams, sql } from '../committed-fixtures.js';

/**
 * Mock Worker (bước 8): giả lập giao thức phía Worker để test handoff và fencing mà không cần máy thật.
 * Chỉ gọi các thao tác của control plane (claim, start, heartbeat, handoff, stop-ack), không truy cập DB
 * trực tiếp. Đồng hồ được tiêm vào để mô phỏng thời gian mà không chờ thật.
 *
 * Giới hạn: đây là giả lập trong tiến trình, chưa phải kiểm thử mạng. Kênh HTTP và các lỗi mạng thật
 * (mất gói, trễ, phân vùng) sẽ kiểm ở giai đoạn sau; ở đây "mất kết nối" được mô phỏng bằng việc
 * worker ngừng gọi API.
 */

export interface Clock {
  now: Date;
}

/** Tiến đồng hồ mô phỏng. */
export function advanceClock(c: Clock, seconds: number): void {
  c.now = new Date(c.now.getTime() + seconds * 1000);
}

export class MockWorker {
  fence: Fence | undefined;
  constructor(
    readonly workerId: string,
    readonly epoch: string,
    private readonly clock: Clock,
  ) {}

  get now(): Date {
    return this.clock.now;
  }

  /** Mô phỏng thời gian trôi qua. */
  advance(seconds: number): void {
    this.clock.now = new Date(this.clock.now.getTime() + seconds * 1000);
  }

  async claim(): Promise<ClaimResult> {
    const p = { ...claimParams(this.workerId, this.epoch), now: this.now };
    const r = await sql.begin((tx: Tx) => claimNext(tx, p));
    if (r.kind === 'claimed') {
      this.fence = {
        projectId: r.projectId,
        taskId: r.taskId,
        attemptId: r.attemptId,
        workerId: this.workerId,
        generation: r.generation,
        controlEpoch: this.epoch,
      };
    }
    return r;
  }

  /** /start: claimed → starting → running. */
  async start(): Promise<OpResult> {
    const f = this.requireFence();
    const a = await sql.begin((tx: Tx) => advanceAttempt(tx, f, 'starting', this.now));
    if (a.kind !== 'ok') return a;
    return sql.begin((tx: Tx) => advanceAttempt(tx, f, 'running', this.now));
  }

  /** Heartbeat: gia hạn lease, mỗi 15 giây theo §7.1. */
  async renew(): Promise<OpResult> {
    const f = this.requireFence();
    return sql.begin((tx: Tx) => renewLease(tx, f, this.now));
  }

  async handoff(): Promise<OpResult & { handoffId?: string }> {
    const f = this.requireFence();
    return sql.begin((tx: Tx) =>
      handoff(
        tx,
        f,
        {
          headCommit: 'a'.repeat(40),
          baseCommit: 'b'.repeat(40),
          manifestKey: 'm/' + f.attemptId,
          evidenceDigest: 'c'.repeat(64),
          usedTokens: 1,
          usedCostMicros: 1,
        },
        this.now,
      ),
    );
  }

  /** Gửi lệnh dừng từ control plane; worker chỉ báo Proof-of-Stop khi đã thật sự dừng. */
  async stopAck(proof: string): Promise<OpResult> {
    const f = this.requireFence();
    return sql.begin((tx: Tx) => confirmCancel(tx, f, proof, this.now));
  }

  /** Yêu cầu hủy từ người dùng: đi qua control plane (không phải worker) nhưng dùng fence hiện tại. */
  async requestCancelViaFence(): Promise<OpResult> {
    const f = this.requireFence();
    return sql.begin((tx: Tx) => requestCancel(tx, f, this.now));
  }

  private requireFence(): Fence {
    if (!this.fence) throw new Error('worker chưa có fence (chưa claim)');
    return this.fence;
  }
}
