// 一周计划接口：读取家庭周计划并增改删菜谱计划项。
import request from '@/utils/request'

/**
 * 查询当前家庭的本周计划，周起点由服务端按北京时间计算。
 * @returns {Promise<{ weekStart: string, memberCount: number, items: object[] }>}
 *   计划项已含菜谱摘要，成员数为家庭实际人数。
 */
export function getPlan() {
  return request.get('/plans')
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
 * 查询做菜抽屉需要的未做份数和库存快照。
 * @param {number} id 当前计划项 ID
 * @returns {Promise<object>} 版本、待做份数和主料行；这个请求不扣库存
 */
export function getCookingDraft(id) {
  return request.get(`/plans/items/${id}/cooking`)
}

/**
 * 提交实际用量，由后端在同一事务扣库存并记录已做。
 * @param {number} id 当前计划项 ID
 * @param {object} data 预览 version 及每个主料的 key、unit、amount
 * @returns {Promise<object>} 已做份数和更新后的版本
 */
export function confirmCooking(id, data) {
  return request.post(`/plans/items/${id}/cooking`, data)
}
