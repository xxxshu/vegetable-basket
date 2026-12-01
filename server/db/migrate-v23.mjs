// V2-3 增量升级。先停写并备份目标库，本脚本不清库、不重新导种子。
import { pool } from './pool.js'

try {
  // 先确认前置家庭迁移与所有需要保留的业务表都存在，避免在选错库时执行 DDL。
  const [columns] = await pool.query(
    `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, DATA_TYPE AS dataType
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`,
  )
  const types = new Map(
    columns.map(({ tableName, columnName, dataType }) => [`${tableName}.${columnName}`, dataType]),
  )
  const required = [
    'users.invite_code',
    'users.joined_at',
    'family.owner_user_id',
    'meal_plans.family_id',
    'pantry_items.family_id',
    'ingredients.unit_base',
    'shopping_lists.plan_signature',
    'shopping_items.checked',
  ]
  if (required.some((name) => !types.has(name)) || types.has('family.member_count')) {
    throw new Error('目标不符合 V2-2 基线，请先核对 DB_NAME 和前置迁移')
  }

  // 先删子表再删父表，不关闭外键检查；三张旧表不承载仍在使用的采购项。
  await pool.query('DROP TABLE IF EXISTS shopping_account_items')
  await pool.query('DROP TABLE IF EXISTS shopping_accounts')
  await pool.query('DROP TABLE IF EXISTS expenses')

  // MySQL 的 DDL 会隐式提交，逐项用旧结构判定，让中断后的升级可以安全重跑。
  const removals = [
    ['family.week_budget_fen', 'ALTER TABLE family DROP COLUMN week_budget_fen'],
    ['meal_plans.budget_fen', 'ALTER TABLE meal_plans DROP COLUMN budget_fen'],
    ['ingredients.price_per_unit', 'ALTER TABLE ingredients DROP COLUMN price_per_unit'],
    ['shopping_items.price_fen', 'ALTER TABLE shopping_items DROP COLUMN price_fen'],
    ['shopping_lists.status', 'ALTER TABLE shopping_lists DROP COLUMN status'],
    ['shopping_lists.confirmed_at', 'ALTER TABLE shopping_lists DROP COLUMN confirmed_at'],
  ]
  for (const [column, sql] of removals) {
    if (types.has(column)) await pool.query(sql)
  }

  // 满周或同餐多菜的计划标识可能超出旧列宽；扩列不改任何已保存的标识。
  if (types.get('shopping_lists.plan_signature') !== 'text') {
    await pool.query('ALTER TABLE shopping_lists MODIFY COLUMN plan_signature TEXT NULL')
  }

  console.log('[db:migrate:v23] 周计划汇总和无金额采购所需结构已就绪')
} catch (error) {
  console.error('[db:migrate:v23] 升级失败：', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
