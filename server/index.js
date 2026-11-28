// 后端入口（R9a）：Express 启动、CORS、JSON 解析、路由挂载、错误处理
// 运行：pnpm server（= node server/index.js），默认 http://127.0.0.1:3000
// 前端开发期由 Vite 把 /api 代理到本服务（R9b 切换后生效）。
import cors from 'cors'
import express from 'express'

import config from './config.js'
import { pool } from './db/pool.js'
import { errorHandler, notFoundHandler } from './middleware/error.js'
import apiRouter from './routes/index.js'

const app = express()

// 1. CORS：只放行本地 Vite 与线上演示域名（curl/Postman 无 Origin 也放行）
app.use(
  cors({
    origin: config.corsOrigins,
    // 演示项目不依赖 cookie，Authorization 头由前端手动带
    credentials: false,
  }),
)

// 2. 请求体解析：默认 100kb 不够用（管理端封面以 dataURL 提交），这里放宽到 10mb
app.use(express.json({ limit: '10mb' }))

// 3. 健康检查：不经过登录鉴权，用于启动自检/部署探活
app.get('/api/health', async (req, res) => {
  try {
    // 真正查一次库，确认连接池可用（启动成功但数据库连不上时能立刻发现）
    await pool.query('SELECT 1')
    res.status(200).json({ code: 0, message: 'ok', data: { status: 'up' } })
  } catch {
    res.status(500).json({ code: 500, message: '数据库连接失败', data: null })
  }
})

// 4. 业务路由：全部挂在 /api 下
app.use('/api', apiRouter)

// 5. 404 兜底 + 统一错误处理（必须放在所有路由之后）
app.use(notFoundHandler)
app.use(errorHandler)

// 6. 启动监听
const server = app.listen(config.port, () => {
  console.log(`[server] 已启动：http://127.0.0.1:${config.port}`)
  console.log(`[server] 健康检查：http://127.0.0.1:${config.port}/api/health`)
  console.log(`[server] 数据库：${config.db.host}:${config.db.port}/${config.db.database}`)
})

// 7. 优雅退出：进程被 Ctrl+C / 容器停止时先关连接池再退出
async function shutdown(signal) {
  console.log(`[server] 收到 ${signal}，正在关闭…`)
  server.close(async () => {
    await pool.end()
    process.exit(0)
  })
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

export default app
