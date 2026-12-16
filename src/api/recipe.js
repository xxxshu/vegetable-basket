// 菜谱相关接口：页面必须通过这里访问菜谱数据，禁止在页面里直接写 axios
import request from '@/utils/request'

/**
 * 查询菜谱列表（分页 + 筛选 + 排序）
 * @param {object} params 筛选字段为 keyword、method、categoryId、dishCategoryId、difficulty 和 stockOnly。
 *   keyword 去掉首尾空白后，匹配菜名中的连续文字。
 *   stockOnly 为 1 时只看现有食材可做的菜谱，sort、page 和 pageSize 控制排序及分页。
 * @returns {Promise<{ list: object[], total: number, page: number, pageSize: number }>}
 *   列表行含 R7 只读标记：source（导入来源 / local）、readOnly（导入菜谱为 true，管理端不可编辑）
 */
export function getRecipeList(params) {
  return request.get('/recipes', { params })
}

/**
 * 查询菜谱详情（含食材清单与步骤）
 * @param {number|string} id 菜谱 id
 * @returns {Promise<object>} 菜谱详情（含 ingredients[] 与 steps[]，食材已 join 出 name）
 */
export function getRecipeDetail(id) {
  return request.get(`/recipes/${id}`)
}

/**
 * 发送想吃通知；同家庭、同账号、同菜谱已通知时不会再写一条。
 * @param {number|string} id 被通知的菜谱 ID
 * @returns {Promise<object>} 当前成员的通知结果
 */
export function notifyRecipeWant(id) {
  return request.post(`/recipes/${id}/want-to-eat`)
}

// ---------- 管理端 CRUD（S5）----------

/**
 * 新增菜谱
 * @param {object} data 菜谱表单数据（含 ingredients / steps）
 * @returns {Promise<object>} 新建后的菜谱
 */
export function createRecipe(data) {
  return request.post('/recipes', data)
}

/**
 * 更新菜谱
 * @param {number|string} id 菜谱 id
 * @param {object} data 菜谱表单数据（含 ingredients / steps）
 * @returns {Promise<object>} 更新后的菜谱
 */
export function updateRecipe(id, data) {
  return request.put(`/recipes/${id}`, data)
}

/**
 * 删除菜谱
 * @param {number|string} id 菜谱 id
 * @returns {Promise<{ id: number }>}
 */
export function deleteRecipe(id) {
  return request.delete(`/recipes/${id}`)
}

/**
 * 更新菜谱上下架状态
 * @param {number|string} id 菜谱 id
 * @param {number} status 1=上架，0=下架
 * @returns {Promise<{ id: number, status: number }>}
 */
export function updateRecipeStatus(id, status) {
  return request.put(`/recipes/${id}/status`, { status })
}
