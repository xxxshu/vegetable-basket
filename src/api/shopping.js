import request from '@/utils/request'

/**
 * 查询某一周的采购清单（未生成时返回 null）
 * @param {{ weekStart: string }} params 周一日期 YYYY-MM-DD
 * @returns {Promise<object|null>}
 */
export function getShoppingList(params) {
  return request.get('/shopping', { params })
}

/**
 * 生成 / 重新生成某一周的采购清单（清单已确认时后端会拒绝）
 * @param {{ weekStart: string }} data
 * @returns {Promise<object>} 采购清单（含 groups / unmergeableGroup / summary）
 */
export function generateShoppingList(data) {
  return request.post('/shopping/generate', data)
}

/**
 * 修改采购清单某一项的分量（建议量只是初始值，用户可自由修改）
 * @param {number|string} id 清单项 id
 * @param {number} amount 新的分量（整数最小单位）
 * @returns {Promise<object>} 更新后的清单项（包含显示用分量）
 */
export function updateShoppingItem(id, amount) {
  return request.patch(`/shopping/items/${id}`, { amount })
}

/**
 * 手动添加一条采购清单项
 * @param {{ weekStart: string, ingredientId: number, amount: number, unit: string, note?: string }} data
 * @returns {Promise<object>} 更新后的采购清单
 */
export function addShoppingItem(data) {
  return request.post('/shopping/items', data)
}

/**
 * 删除一条采购清单项
 * @param {number|string} id 清单项 id
 * @returns {Promise<{ id: number, summary: object }>}
 */
export function deleteShoppingItem(id) {
  return request.delete(`/shopping/items/${id}`)
}
