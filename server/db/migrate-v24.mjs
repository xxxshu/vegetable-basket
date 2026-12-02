// V2-4 增量升级：停写、备份后执行。不复制旧到期日为包装日期，也不重新导种子。
import { pool } from './pool.js'

try {
  const [columns] = await pool.query(
    `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`,
  )
  const types = new Map(
    columns.map((row) => [`${row.TABLE_NAME}.${row.COLUMN_NAME}`, row.DATA_TYPE]),
  )
  if (
    types.get('shopping_lists.plan_signature') !== 'text' ||
    types.has('family.week_budget_fen') ||
    !types.has('pantry_items.family_id')
  ) {
    throw new Error('目标不符合 V2-3 基线，请先核对 DB_NAME 和前置迁移')
  }
  // 原列可能来自默认七天或手填，来源无法区分；只改名留底，现有值不变。
  if (types.has('pantry_items.expire_at')) {
    await pool.query(
      'ALTER TABLE pantry_items CHANGE COLUMN expire_at legacy_expires_at DATE NULL DEFAULT NULL',
    )
  } else if (!types.has('pantry_items.legacy_expires_at')) {
    throw new Error('缺少原冰箱日期字段，请核对数据库结构')
  }
  // DDL 会隐式提交；逐项识别已存在列，使迁移中断后可以重跑。
  const additions = [
    ['storage_method', 'ALTER TABLE pantry_items ADD COLUMN storage_method VARCHAR(10) NULL'],
    ['package_expires_at', 'ALTER TABLE pantry_items ADD COLUMN package_expires_at DATE NULL'],
    ['suggested_at', 'ALTER TABLE pantry_items ADD COLUMN suggested_at DATE NULL'],
    ['storage_rule', 'ALTER TABLE pantry_items ADD COLUMN storage_rule VARCHAR(64) NULL'],
  ]
  for (const [column, sql] of additions) {
    if (!types.has(`pantry_items.${column}`)) await pool.query(sql)
  }
  // 原到期日已不参与排序和过滤，去掉旧索引；按家庭查批次仍走原家庭索引。
  const [indexes] = await pool.query(
    "SHOW INDEX FROM pantry_items WHERE Key_name = 'idx_pantry_expire'",
  )
  if (indexes.length) await pool.query('ALTER TABLE pantry_items DROP INDEX idx_pantry_expire')
  console.log('[db:migrate:v24] 冰箱批次结构已就绪；旧日期仅留底')
} catch (error) {
  console.error('[db:migrate:v24] 升级失败：', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
