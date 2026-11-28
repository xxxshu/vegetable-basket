// 数据库重置脚本（R9a）：DROP 数据库 → CREATE → 执行 schema.sql → 全量种子
// 运行：pnpm db:reset（会清空并重建 vegetable_basket 库，仅供本地开发/演示）
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import mysql from 'mysql2/promise'

import config from '../config.js'
import { pool } from './pool.js'
import { seedDatabase } from './seed.mjs'

// 数据库名只允许字母/数字/下划线：既用于 CREATE DATABASE 也用于拼 SQL，必须先做白名单校验
const databaseName = String(config.db.database)
if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
  console.error(`[db:reset] 非法的数据库名：${databaseName}`)
  process.exit(1)
}

/**
 * 建库 + 建表
 * 说明：DDL 需要多语句执行，这里单独用一条连接（连接池的 multipleStatements 是关闭的）
 */
async function createDatabaseAndSchema() {
  const adminConnection = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    multipleStatements: true,
  })
  try {
    console.log(`[db:reset] 重建数据库：${databaseName}`)
    await adminConnection.query(`DROP DATABASE IF EXISTS \`${databaseName}\``)
    await adminConnection.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    )

    // 读取 schema.sql 并整体执行（文件内是标准建表语句）
    const schemaPath = fileURLToPath(new URL('./schema.sql', import.meta.url))
    const schemaSql = await readFile(schemaPath, 'utf8')
    // 先切到新库：建表语句里没有写库名，不 USE 会报 "No database selected"
    await adminConnection.query(`USE \`${databaseName}\``)
    await adminConnection.query(schemaSql)
    console.log('[db:reset] 建表完成')
  } finally {
    await adminConnection.end()
  }
}

try {
  await createDatabaseAndSchema()
  const stats = await seedDatabase(pool)
  console.log('[db:reset] 种子导入完成：', JSON.stringify(stats))
  console.log('[db:reset] 下一步：pnpm server 启动后端，或 pnpm dev 启动前端')
  await pool.end()
  process.exit(0)
} catch (error) {
  console.error('[db:reset] 失败：', error)
  await pool.end().catch(() => {})
  process.exit(1)
}
