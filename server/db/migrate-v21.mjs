// V2-1 增量升级。运行前停止后端，并备份 server/.env 指向的现有数据库。
import { pool, withTransaction } from './pool.js'

// R9b 所有演示业务数据已指向此家庭，因此只补用户与户主关联。
const DEMO_FAMILY_ID = 1
const DEMO_USERNAME = 'family'

/**
 * 检查旧库与已执行的结构步骤，便于 DDL 完成后中断时重跑。
 * @returns {Promise<{hasFamilyId: boolean, hasOwnerId: boolean, demoOwnerId: number | null}>}
 */
async function inspectDatabase() {
  // 每张表的列和约束由同一条 ALTER TABLE 添加。
  const [columns] = await pool.query(
    `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND ((TABLE_NAME = 'users' AND COLUMN_NAME = 'family_id')
          OR (TABLE_NAME = 'family' AND COLUMN_NAME = 'owner_user_id'))`,
  )
  const hasFamilyId = columns.some((column) => column.tableName === 'users')
  const hasOwnerId = columns.some((column) => column.tableName === 'family')

  // 旧结构缺少的字段按待补关联处理，仅读取迁移所需的身份数据。
  const [users] = await pool.query(
    `SELECT id, username, role, ${hasFamilyId ? 'family_id' : 'NULL AS family_id'} FROM users`,
  )
  const [families] = await pool.query(
    `SELECT id, ${hasOwnerId ? 'owner_user_id' : 'NULL AS owner_user_id'} FROM family`,
  )
  const unassignedUsers = users.filter((user) => user.role === 'family' && user.family_id == null)
  const familiesWithoutOwner = families.filter((family) => family.owner_user_id == null)

  // 空库和已迁移的家庭均无需补归属，避免重跑时覆盖新注册数据。
  if (unassignedUsers.length === 0 && familiesWithoutOwner.length === 0) {
    return { hasFamilyId, hasOwnerId, demoOwnerId: null }
  }

  // 只处理 R9b 的单家庭演示结构，未知用户或其他家庭须先核对实际归属。
  const [demoFamily] = families
  const demoOwner = users.find((user) => user.username === DEMO_USERNAME && user.role === 'family')
  if (
    families.length !== 1 ||
    demoFamily.id !== DEMO_FAMILY_ID ||
    !demoOwner ||
    users.some((user) => user.role === 'family' && user.id !== demoOwner.id) ||
    (demoOwner.family_id != null && demoOwner.family_id !== demoFamily.id) ||
    (demoFamily.owner_user_id != null && demoFamily.owner_user_id !== demoOwner.id)
  ) {
    throw new Error('现有家庭或普通用户与 R9b 演示基线有冲突，请先核对账号与家庭归属')
  }

  // 输出待关联的两个 ID，便于迁移前后核对。
  console.log(`[db:migrate:v21] 将户主用户 ${demoOwner.id} 关联到演示家庭 ${demoFamily.id}`)
  return { hasFamilyId, hasOwnerId, demoOwnerId: demoOwner.id }
}

try {
  const { hasFamilyId, hasOwnerId, demoOwnerId } = await inspectDatabase()

  // MySQL DDL 会单独提交，重跑时跳过此前成功的表变更。
  if (!hasFamilyId) {
    await pool.query(`ALTER TABLE users
      ADD COLUMN family_id INT UNSIGNED NULL,
      ADD CONSTRAINT fk_users_family FOREIGN KEY (family_id) REFERENCES family (id)`)
  }
  if (!hasOwnerId) {
    await pool.query(`ALTER TABLE family
      ADD COLUMN owner_user_id INT UNSIGNED NULL,
      ADD UNIQUE KEY uk_family_owner (owner_user_id),
      ADD CONSTRAINT fk_family_owner FOREIGN KEY (owner_user_id) REFERENCES users (id)`)
  }

  if (demoOwnerId != null) {
    // 两个方向的关联同时提交，避免出现只设置户主或只设置用户归属的中间状态。
    await withTransaction(async (conn) => {
      await conn.query('UPDATE users SET family_id = ? WHERE id = ? AND family_id IS NULL', [
        DEMO_FAMILY_ID,
        demoOwnerId,
      ])
      await conn.query(
        'UPDATE family SET owner_user_id = ?, updated_at = updated_at WHERE id = ? AND owner_user_id IS NULL',
        [demoOwnerId, DEMO_FAMILY_ID],
      )
    })
  }

  // 原家庭、业务及共享字典行沿用其原始 ID。
  console.log('[db:migrate:v21] 家庭归属结构已就绪')
} catch (error) {
  console.error('[db:migrate:v21] 升级失败：', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
