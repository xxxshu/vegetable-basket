// 一周计划接口：读取家庭周计划并增改删菜谱计划项。
import request from '@/utils/request'

/**
 * 查询某一周的计划
 * @param {{ weekStart: string }} params 周一日期 YYYY-MM-DD
 * @returns {Promise<{ weekStart: string, memberCount: number, items: object[] }>}
 *   计划项已含菜谱摘要，成员数为家庭实际人数。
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

/** 读取本次未做份数、主要食材建议量和可用库存。 */
export function getCookingDraft(id) {
  return request.get(`/plans/items/${id}/cooking`)
}

/** 按预览版本提交逐项实际用量，服务器原子记录已做和批次扣减。 */
export function confirmCooking(id, data) {
  return request.post(`/plans/items/${id}/cooking`, data)
}
