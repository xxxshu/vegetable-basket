// V2-6 冰箱零库存修复迁移：先停止后端并备份，只清理数量为零的历史批次。
import { pool, withTransaction } from './pool.js'

try {
  // 检查当前库包含冰箱记录的主键、家庭归属和数量字段，防止迁移跑到错误版本的库。
  const [[baseline]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'pantry_items' AND COLUMN_NAME IN ('id', 'family_id', 'amount')`,
  )
  if (Number(baseline.total) !== 3)
    throw new Error('目标缺少当前冰箱批次结构，请核对 DB_NAME 和前置迁移')

  // 一次事务只删除已无库存的旧行；其他数量、家庭和食材批次保持不变。
  const deletedRows = await withTransaction(async (conn) => {
    const [result] = await conn.query('DELETE FROM pantry_items WHERE amount = 0')
    return Number(result.affectedRows)
  })

  // 报告实际清理行数，重跑时若已清理则显示 0，不会影响后续库存。
  console.log(`[db:migrate:v30] 已清理 ${deletedRows} 条零库存冰箱批次`)
} catch (error) {
  // 留下非零退出码，避免迁移失败时终端仍显示成功。
  console.error('[db:migrate:v30]', error.message)
  process.exitCode = 1
} finally {
  // 迁移脚本是一次性进程，结束前显式关闭连接池。
  await pool.end()
}
