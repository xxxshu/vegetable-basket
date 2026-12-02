// V2-5 增量升级：备份并停写后执行，只新增家庭动态表，不导种子。
import { readFile } from 'node:fs/promises'

import { pool } from './pool.js'

try {
  // 旧库应先保留原日期并新增存放方式，避免越过 V2-4 迁移。
  const [[baseline]] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'pantry_items' AND COLUMN_NAME IN ('legacy_expires_at', 'storage_method')`,
  )
  if (Number(baseline.total) !== 2)
    throw new Error('目标不符合 V2-4 基线，请核对 DB_NAME 和前置迁移')

  // 只执行 schema 中新增的一条 DDL，新建库和升级库共用同一套约束。
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  const [createActivities] =
    schema.match(/^CREATE TABLE IF NOT EXISTS family_activities \([\s\S]*?;/m) || []
  if (!createActivities) throw new Error('schema.sql 缺少家庭动态表定义')
  await pool.query(createActivities)
  console.log('[db:migrate:v25] 家庭动态表就绪；原数据未改动')
} catch (error) {
  console.error('[db:migrate:v25]', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
