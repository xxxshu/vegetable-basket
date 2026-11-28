// 冰箱接口（S7 查询用于采购聚合抵扣；R5 起不参与采购，R6 更名「冰箱」并改为 7 个分类折叠面板 + 临期双视图）
import request from '@/utils/request'

/**
 * 查询冰箱食材：不传分页参数时返回完整数组（R6 冰箱页分类/临期面板一次取全量）
 * 说明：调味类不纳入冰箱，接口不会返回 categoryId=6 的条目
 * @returns {Promise<Array<{ id, ingredientId, name, categoryId, categoryName, amount, unit, display, boughtAt, expireAt, daysLeft }>>}
 */
export function getPantry() {
  return request.get('/pantry')
}

/**
 * 分页查询冰箱食材（保留给需要翻页的表格场景；R6 冰箱页改用 getPantry 数组）
 * @param {{ keyword?: string, categoryId?: number|string, page?: number, pageSize?: number }} params
 * @returns {Promise<{ list: object[], total: number, page: number, pageSize: number }>}
 */
export function getPantryPage(params) {
  return request.get('/pantry', { params })
}

/**
 * 新增冰箱食材：同一食材不同批次分行记录，各自有购买日与到期日
 * R6：name 支持字典外自由名称，保存后按名称自动归入品类（识别不了归「其他」；调味类拒绝保存）
 * @param {{ name: string, amount: number, unit?: 'g'|'ml'|'个', boughtAt?: string, expireAt?: string }} data
 * @returns {Promise<object>} 新增后的冰箱行（含 categoryId / categoryName / display / daysLeft）
 */
export function createPantryItem(data) {
  return request.post('/pantry', data)
}

/**
 * 编辑冰箱食材（名称 / 数量 / 单位 / 购买日 / 到期日；名称变化会重新归类）
 * @param {number|string} id 冰箱行 id
 * @param {object} data 需要修改的字段
 * @returns {Promise<object>} 更新后的冰箱行
 */
export function updatePantryItem(id, data) {
  return request.put(`/pantry/${id}`, data)
}

/**
 * 删除冰箱食材
 * @param {number|string} id 冰箱行 id
 * @returns {Promise<{ id: number }>}
 */
export function deletePantryItem(id) {
  return request.delete(`/pantry/${id}`)
}
