// MySQL 连接池（R9a）
// 全项目统一通过这里访问数据库：路由/中间件只拿 pool 执行参数化 SQL，不各自 createConnection。
// 约定：
// - dateStrings: true → DATE/DATETIME 都保留为字符串；入库日保留日期，动态时刻由接口标明 UTC。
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
  // 单次调用只接受一条语句；用户传入的值仍必须用占位符绑定。
  multipleStatements: false,
})

/**
 * 从连接池取一个连接执行事务
 * 用法：await withTransaction(async (conn) => { ... conn.query ... })
 * @param {(connection: import('mysql2/promise').PoolConnection) => Promise<any>} handler 事务回调
 * @returns {Promise<any>} handler 的返回值
 */
export async function withTransaction(handler) {
  // 事务绑定数据库连接。回调必须用 conn 查询，换用 pool 可能借到另一条连接。
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await handler(connection)
    // 等整条业务链执行完才提交；调用方拿到结果时，写入已经生效。
    await connection.commit()
    return result
  } catch (error) {
    // 撤销这个事务中的全部修改，由调用方接着处理错误。
    await connection.rollback()
    throw error
  } finally {
    // 不管成功还是失败都要归还连接，否则连接池会被逐渐占满。
    connection.release()
  }
}
