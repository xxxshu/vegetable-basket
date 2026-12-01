// API 路由汇总（R9b）：所有接口统一挂在 /api 前缀下，与前端 VITE_API_BASE_URL=/api 对齐
import { Router } from 'express'

import authRouter from './auth.js'
import dictRouter from './dict.js'
import expensesRouter from './expenses.js'
import familyRouter from './family.js'
import pantryRouter from './pantry.js'
import plansRouter from './plans.js'
import recipesRouter from './recipes.js'
import recommendRouter from './recommend.js'
import shoppingRouter from './shopping.js'
import statsRouter from './stats.js'
import usersRouter from './users.js'

const apiRouter = Router()

// 认证：/api/auth/register、/api/auth/login、/api/auth/me
apiRouter.use('/auth', authRouter)
// 菜谱：/api/recipes、/api/recipes/:id（管理端 CRUD 复用同一批路由，按角色校验）
apiRouter.use('/recipes', recipesRouter)
// 字典：/api/categories、/api/ingredients
apiRouter.use('/', dictRouter)
// 一周计划：/api/plans
apiRouter.use('/plans', plansRouter)
// 家庭设置与协作：/api/family、/api/family/members、/api/family/join
apiRouter.use('/family', familyRouter)
// 用户管理：/api/admin/users
apiRouter.use('/admin/users', usersRouter)
// 冰箱：/api/pantry
apiRouter.use('/pantry', pantryRouter)
// 采购 / 核算：/api/shopping、/api/shopping/account
apiRouter.use('/shopping', shoppingRouter)
// 支出：/api/expenses
apiRouter.use('/expenses', expensesRouter)
// 统计：/api/stats/*
apiRouter.use('/stats', statsRouter)
// 智能配菜：/api/ai/recommend
apiRouter.use('/ai', recommendRouter)

export default apiRouter
