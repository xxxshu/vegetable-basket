// 后端配置（R9a）：统一从 server/.env 读取数据库与 token 配置
// 说明：server/.env 含数据库密码与 token 密钥，已加入 .gitignore / .vercelignore，禁止入库；
//       仓库只保留 .env.example 作为模板。
import { fileURLToPath } from 'node:url'

import dotenv from 'dotenv'

// 显式指定 server/.env：后端可能从项目根目录或 server/ 目录启动，不能依赖 process.cwd()
dotenv.config({ path: fileURLToPath(new URL('./.env', import.meta.url)) })

/**
 * 读取环境变量并提供默认值
 * @param {string} key 环境变量名
 * @param {string|number} fallback 默认值
 * @returns {string}
 */
function env(key, fallback) {
  const value = process.env[key]
  return value === undefined || value === '' ? String(fallback) : value
}

// CORS 白名单：本地 Vite（5173/5174）+ 线上 Vercel 演示域名；多个用逗号分隔
const corsOrigins = env(
  'CORS_ORIGINS',
  'http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,https://vegetable-basket-flax.vercel.app',
)
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)

const config = {
  // Express 监听端口；前端 Vite 代理 /api → 3000
  port: Number(env('PORT', 3000)),
  // MySQL 连接配置（本机 MySQL 9.4，默认 3306）
  db: {
    host: env('DB_HOST', '127.0.0.1'),
    port: Number(env('DB_PORT', 3306)),
    user: env('DB_USER', 'root'),
    password: env('DB_PASSWORD', ''),
    database: env('DB_NAME', 'vegetable_basket'),
  },
  // token 签名密钥：必须换成随机长字符串（.env.example 里有提示）；演示项目默认值仅供本地
  tokenSecret: env('TOKEN_SECRET', 'dev-only-token-secret-change-me'),
  // token 有效期（天）：与文档一致默认 7 天
  tokenTtlDays: Number(env('TOKEN_TTL_DAYS', 7)),
  // CORS 白名单
  corsOrigins,
}

// 生产环境必须显式配置 TOKEN_SECRET，避免用默认密钥签发 token
if (process.env.NODE_ENV === 'production' && config.tokenSecret.startsWith('dev-only')) {
  console.warn('[server] 警告：生产环境必须配置自己的 TOKEN_SECRET')
}

export default config
