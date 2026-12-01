// V2-2 增量升级。运行前停止后端，并备份 server/.env 指向的 V2-1 数据库。
import { pool, withTransaction } from './pool.js'
import { withInviteCode } from '../utils/invite.js'

try {
  // 先确认上一阶段的双向家庭关联已经存在，避免在旧结构上执行一半后才报错。
  const [columns] = await pool.query(
    `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('users', 'family')`,
  )
  const userColumns = new Set(
    columns.filter((column) => column.tableName === 'users').map((column) => column.columnName),
  )
  const familyColumns = new Set(
    columns.filter((column) => column.tableName === 'family').map((column) => column.columnName),
  )
  if (!userColumns.has('family_id') || !familyColumns.has('owner_user_id')) {
    throw new Error('请先执行 pnpm db:migrate:v21')
  }

  // 两列与索引由一条 DDL 增加，本阶段脚本中途退出后可跳过已成功的结构变更。
  const hasInviteCode = userColumns.has('invite_code')
  if (hasInviteCode !== userColumns.has('joined_at')) {
    throw new Error('用户表的邀请码与加入时间字段不完整，请先核对表结构')
  }
  if (!hasInviteCode) {
    await pool.query(`ALTER TABLE users
      ADD COLUMN invite_code CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL,
      ADD COLUMN joined_at DATETIME(6) NULL,
      ADD UNIQUE KEY uk_users_invite_code (invite_code)`)
  }

  // 迁移前已在同一个家庭的账号以注册时间作为加入时间。管理员没有家庭字段。
  const upgraded = await withTransaction(async (conn) => {
    // 全部存量身份一次提交，重跑时已有邀请码和加入时间会保留。
    const [users] = await conn.query(
      "SELECT id FROM users WHERE role = 'family' AND family_id IS NOT NULL AND (invite_code IS NULL OR joined_at IS NULL) ORDER BY id",
    )
    for (const { id } of users) {
      await withInviteCode((code) =>
        conn.query(
          'UPDATE users SET invite_code = COALESCE(invite_code, ?), joined_at = COALESCE(joined_at, created_at) WHERE id = ?',
          [code, id],
        ),
      )
    }
    return users.length
  })

  // 家庭人数从真实成员计算，旧的手填字段已没有读写入口。
  if (familyColumns.has('member_count')) {
    await pool.query('ALTER TABLE family DROP COLUMN member_count')
  }

  console.log(`[db:migrate:v22] 家庭协作结构已就绪，补齐 ${upgraded} 个现有账号`)
} catch (error) {
  console.error('[db:migrate:v22] 升级失败：', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
