// API 路由汇总（R9a）：所有接口统一挂在 /api 前缀下，与前端 VITE_API_BASE_URL=/api 对齐
import { Router } from 'express'

import authRouter from './auth.js'
import dictRouter from './dict.js'
import recipesRouter from './recipes.js'

const apiRouter = Router()

// 认证：/api/auth/login、/api/auth/me
apiRouter.use('/auth', authRouter)
// 菜谱：/api/recipes、/api/recipes/:id（管理端 CRUD 复用同一批路由，按角色校验）
apiRouter.use('/recipes', recipesRouter)
// 字典：/api/categories、/api/ingredients（不在 /dict 前缀下，与 Mock 契约一致）
apiRouter.use('/', dictRouter)

export default apiRouter
