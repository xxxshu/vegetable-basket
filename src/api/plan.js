// 一周计划接口（S6 / R4）：本周查询、增改删、本周预算
import request from '@/utils/request'

/**
 * 查询某一周的计划
 * @param {{ weekStart: string }} params 周一日期 YYYY-MM-DD
 * @returns {Promise<{ weekStart: string, memberCount: number, budgetFen: number, items: object[] }>}
 *   items 已 join 菜谱信息与每份成本；budgetFen 为本周计划预算（未设置时继承家庭周预算）
 */
export function getPlan(params) {
  return request.get('/plans', { params })
}

/**
 * 添加一道菜到某一格的某一餐
 * @param {{ weekStart: string, date: string, mealType: string, recipeId: number, servings: number }} data
 * @returns {Promise<object>} 新增的计划项（已 join 菜谱信息）
 */
export function addPlanItem(data) {
  return request.post('/plans/items', data)
}

/**
 * 修改计划项（S6 主要改份数）
 * @param {number|string} id 计划项 id
 * @param {{ servings?: number }} data
 * @returns {Promise<object>} 更新后的计划项
 */
export function updatePlanItem(id, data) {
  return request.put(`/plans/items/${id}`, data)
}

/**
 * 删除计划项
 * @param {number|string} id 计划项 id
 * @returns {Promise<{ id: number }>}
 */
export function deletePlanItem(id) {
  return request.delete(`/plans/items/${id}`)
}

/**
 * 修改本周预算（R4）：只写本周计划，不回写家庭设置
 * @param {{ weekStart: string, budgetFen: number }} data 周起始日期 + 预算（分）
 * @returns {Promise<{ weekStart: string, budgetFen: number }>}
 */
export function updatePlanBudget(data) {
  return request.put('/plans/budget', data)
}
