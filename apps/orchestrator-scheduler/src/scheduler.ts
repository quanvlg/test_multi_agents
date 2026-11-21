/**
 * Scheduler khởi động với readiness = false và chỉ bật sau khi reconcile xong (spec §10.1).
 * Nếu reconcile lỗi, scheduler vẫn không sẵn sàng và ném lỗi ra ngoài (fail closed).
 */
export class Scheduler {
  private ready = false;

  isReady(): boolean {
    return this.ready;
  }

  async start(reconcile: () => Promise<void>): Promise<void> {
    this.ready = false;
    await reconcile();
    this.ready = true;
  }
}
