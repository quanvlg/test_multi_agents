import type { Tx } from './claim.js';

/**
 * Thêm cạnh phụ thuộc (§4.2). Khóa project trước rồi mới kiểm chu trình, nên hai thao tác
 * A→B và B→A đồng thời được tuần tự hóa: thao tác sau thấy cạnh của thao tác trước và bị từ chối (T06).
 * Không được sửa phụ thuộc khi task đã từ executing trở đi.
 */

const EDITABLE: readonly string[] = ['draft', 'ready', 'retry_wait', 'blocked', 'changes_requested'];

export type DagResult = 'ok' | 'self' | 'cycle' | 'status_locked' | 'not_found';

export async function addDependency(tx: Tx, projectId: string, taskId: string, dependsOn: string): Promise<DagResult> {
  if (taskId === dependsOn) return 'self';

  // Khóa project graph trước (§4.2). Mọi thao tác sửa cạnh của project đi qua khóa này.
  await tx`select 1 from projects where id = ${projectId} for update`;

  const [t] = await tx<
    { status: string }[]
  >`select status from tasks where project_id = ${projectId} and id = ${taskId}`;
  if (!t) return 'not_found';
  if (!EDITABLE.includes(t.status)) return 'status_locked';

  // Thêm A→B tạo chu trình nếu B đã (bắc cầu) phụ thuộc vào A.
  const reach = await tx<{ id: string }[]>`
    with recursive deps(id) as (
      select depends_on_task_id from task_dependencies where project_id = ${projectId} and task_id = ${dependsOn}
      union
      select d.depends_on_task_id from task_dependencies d
      join deps on d.project_id = ${projectId} and d.task_id = deps.id
    )
    select id from deps where id = ${taskId}`;
  if (reach.length > 0) return 'cycle';

  await tx`insert into task_dependencies (project_id, task_id, depends_on_task_id) values (${projectId}, ${taskId}, ${dependsOn})`;
  return 'ok';
}
