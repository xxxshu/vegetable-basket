// 旧食材字典的统一保质期已停用，冰箱按各批次的包装到期或存放建议计算日期。
import { pool } from './pool.js'

try {
  // 先确认目标库已有食材字典和 V2-4 的批次到期字段，再移除旧口径。
  const [[baseline]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     AND ((TABLE_NAME = 'ingredients' AND COLUMN_NAME = 'unit_base')
       OR (TABLE_NAME = 'pantry_items' AND COLUMN_NAME IN ('package_expires_at', 'suggested_at')))`,
  )
  if (Number(baseline.total) !== 3)
    throw new Error('目标不符合 V2-4 冰箱批次结构，请核对 DB_NAME 和前置迁移')

  // 新库和已升级的库没有旧列，检查存在性后再执行单条 DDL，便于重复运行。
  const [[column]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'ingredients' AND COLUMN_NAME = 'shelf_life_days'`,
  )
  if (Number(column.total) > 0) {
    await pool.query('ALTER TABLE ingredients DROP COLUMN shelf_life_days')
    console.log('[db:migrate:v29] 食材字典旧保质期列已移除')
  } else {
    console.log('[db:migrate:v29] 食材字典没有旧保质期列，已跳过')
  }
} catch (error) {
  console.error('[db:migrate:v29]', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
