// 为旧库补充个人动态清空位置，已有动态和偏好数据保留。
import { pool } from './pool.js'

try {
  // 动态表与计划版本齐全时才执行，防止在未完成前置升级的库上跳步。
  const [[baseline]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     AND ((TABLE_NAME = 'family_activities' AND COLUMN_NAME = 'id')
       OR (TABLE_NAME = 'meal_plan_items' AND COLUMN_NAME = 'version'))`,
  )
  if (Number(baseline.total) !== 2)
    throw new Error('目标不符合 V2-6 基线，请核对 DB_NAME 和前置迁移')

  // 首次部署或重跑时共用默认 0，原有账号仍然可以看到原先的动态。
  const [[column]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'users' AND COLUMN_NAME = 'activity_cleared_through'`,
  )
  if (Number(column.total) === 0) {
    await pool.query(
      'ALTER TABLE users ADD activity_cleared_through INT UNSIGNED NOT NULL DEFAULT 0',
    )
  }
  console.log('[db:migrate:v28] 个人动态清空位置就绪')
} catch (error) {
  console.error('[db:migrate:v28]', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
