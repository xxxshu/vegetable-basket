// MySQL 连接池（R9a）
// 全项目统一通过这里访问数据库：路由/中间件只拿 pool 执行参数化 SQL，不各自 createConnection。
// 约定：
// - dateStrings: true → DATE/DATETIME 直接返回 'YYYY-MM-DD' 字符串，避免时区转换导致日期偏移
// - charset utf8mb4 → 支持中文与 emoji
import mysql from 'mysql2/promise'

import config from '../config.js'

/**
 * 全局连接池
 * 使用方式：pool.query(sql, params) / pool.execute(sql, params)（参数一律用 ? 占位）
 */
export const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  dateStrings: true,
  // 关闭多语句：业务 SQL 一律单条 + 参数化，防止注入
  multipleStatements: false,
})

/**
 * 从连接池取一个连接执行事务
 * 用法：await withTransaction(async (conn) => { ... conn.query ... })
 * @param {(connection: import('mysql2/promise').PoolConnection) => Promise<any>} handler 事务回调
 * @returns {Promise<any>} handler 的返回值
 */
export async function withTransaction(handler) {
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await handler(connection)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
