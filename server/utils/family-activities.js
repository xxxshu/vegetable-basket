// 动态只记录已经成功的业务事件，写入沿用调用者的事务。
import { pool, withTransaction } from '../db/pool.js'
import { badRequest, unauthorized } from './errors.js'
import { lockFamily } from './family-members.js'

/** 锁住家庭和操作者，避免请求与加入其他家庭、删除账号交错时写进旧家庭。 */
export async function lockFamilyActor(conn, session) {
  // 和成员操作保持相同的加锁顺序：家庭在前、用户在后。
  await lockFamily(conn, session.familyId)
  const [[actor]] = await conn.query(
    "SELECT id, family_id, username FROM users WHERE id = ? AND role = 'family' AND status = 1 FOR UPDATE",
    [session.id],
  )
  if (!actor) throw unauthorized()
  if (actor.family_id !== session.familyId) throw badRequest('你的家庭已变化，请刷新后重试')
  return actor
}

/** 保存显示快照；手动入库没有菜谱 id，同名食材的多次入库各自保留。 */
export async function recordFamilyActivity(conn, actor, type, objectName, recipeId = null) {
  // UTC 时刻存入 DATETIME，避免数据库会话时区影响展示。
  await conn.query(
    `INSERT INTO family_activities (family_id, actor_id, actor_name, type, recipe_id, object_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
    [actor.family_id, actor.id, actor.username, type, recipeId, objectName],
  )
}

/** 读取这个家庭成员是否已经通知过这道菜；可在通知事务里复用。 */
export async function hasRecipeNotice(session, recipeId, conn = pool) {
  const [[activity]] = await conn.query(
    `SELECT id FROM family_activities
     WHERE family_id = ? AND actor_id = ? AND type = 'want_recipe' AND recipe_id = ?`,
    [session.familyId, session.id, recipeId],
  )
  return Boolean(activity)
}

/** 按账号当前家庭取清空位置之后的最近 20 条，保留共享动态。 */
export async function getFamilyActivities(userId) {
  const [rows] = await pool.query(
    `SELECT a.id, a.actor_name, a.type, a.object_name, a.created_at
     FROM users u JOIN family_activities a ON a.family_id = u.family_id
     WHERE u.id = ? AND u.role = 'family' AND u.status = 1 AND a.id > u.activity_cleared_through
     ORDER BY a.created_at DESC, a.id DESC LIMIT 20`,
    [userId],
  )
  // DATETIME 没有时区后缀；接口补明 UTC，由界面按北京时间格式化。
  return rows.map((row) => ({
    id: row.id,
    actorName: row.actor_name,
    type: row.type,
    objectName: row.object_name,
    createdAt: `${row.created_at.replace(' ', 'T')}Z`,
  }))
}

/** 写入当前账号已清空的最大动态 ID。家庭记录继续保留给其他成员。 */
export async function clearFamilyActivities(session) {
  await withTransaction(async (conn) => {
    // 与发布动态串行，再核对操作者还在当前家庭，避免新家庭误用旧进度。
    const actor = await lockFamilyActor(conn, session)
    const [[latest]] = await conn.query(
      'SELECT COALESCE(MAX(id), 0) AS lastId FROM family_activities WHERE family_id = ?',
      [actor.family_id],
    )
    // 重复清空只推进自己的位置，发布在这次清空之后的动态仍会显示。
    await conn.query(
      'UPDATE users SET activity_cleared_through = GREATEST(activity_cleared_through, ?) WHERE id = ?',
      [latest.lastId, actor.id],
    )
  })
}
