// V2-6 增量升级：先停写、备份；不会重导种子，也不删除已失去菜谱引用的历史项。
import { pool, withTransaction } from './pool.js'

try {
  // V2-5 已有家庭动态表，早期库应先补齐前置迁移。
  const [[baseline]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'family_activities'`,
  )
  if (!baseline.total) throw new Error('目标不符合 V2-5 基线，请核对数据库及前置迁移')
  const [[index]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'meal_plan_items'
     AND INDEX_NAME = 'uk_plan_items_slot_recipe' AND NON_UNIQUE = 0`,
  )

  if (!index.total) {
    const total = await withTransaction(async (conn) => {
      // 后端停写时整理旧项；保留最小 ID、最前排序和完整份数。
      const [groups] = await conn.query(
        `SELECT i.plan_id, i.date, i.meal_type, i.recipe_id, MIN(i.id) AS keep_id,
                SUM(i.servings) AS total, MIN(i.sort) AS first_sort
         FROM meal_plan_items i WHERE i.recipe_id IS NOT NULL
         GROUP BY i.plan_id, i.date, i.meal_type, i.recipe_id HAVING COUNT(*) > 1`,
      )
      const oversized = groups.find((row) => Number(row.total) > 10 || Number(row.total) < 1)
      if (oversized) {
        throw new Error(
          `计划项 ${oversized.keep_id} 合并后为 ${oversized.total} 份，先核实原记录；未改数据`,
        )
      }
      for (const group of groups) {
        await conn.query('UPDATE meal_plan_items SET servings = ?, sort = ? WHERE id = ?', [
          group.total,
          group.first_sort,
          group.keep_id,
        ])
        await conn.query(
          `DELETE FROM meal_plan_items
           WHERE plan_id = ? AND date = ? AND meal_type = ? AND recipe_id = ? AND id <> ?`,
          [group.plan_id, group.date, group.meal_type, group.recipe_id, group.keep_id],
        )
      }
      return groups.length
    })
    // MySQL DDL 单独提交；即使建索引失败，已合并行的总份数也没变，可安全重跑。
    await pool.query(
      `ALTER TABLE meal_plan_items
       ADD COLUMN cooked_servings SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER servings,
       ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 0 AFTER cooked_servings,
       ADD UNIQUE KEY uk_plan_items_slot_recipe (plan_id, date, meal_type, recipe_id)`,
    )
    console.log(`[db:migrate:v26] 合并 ${total} 组历史计划，原计划份数已保留`)
  }
  console.log('[db:migrate:v26] 计划唯一键与已做份数字段就绪')
} catch (error) {
  console.error('[db:migrate:v26]', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
