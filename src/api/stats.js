// 数据统计接口（S8；R3 删除工作台、R7 精简为 3 图）
// R7 清理：营养雷达移除后 nutrition 接口前端不再使用，已删除
// 数据来源：支出（S7 确认核算写入的 expenses）+ 一周计划 + 菜谱营养（每份）。
// 统计口径见各函数注释；金额一律「分」，由页面用 utils/format.js 转成元展示。
import request from '@/utils/request'

/**
 * 支出趋势：按周汇总的支出金额（金额单位：分）
 * @param {{ weeks?: number }} params 统计周数（1 / 4 / 8，默认 8）
 * @returns {Promise<Array<{ weekStart: string, budget: number|null, actual: number }>>}
 */
export function getExpenseTrend(params) {
  return request.get('/stats/expense-trend', { params })
}

/**
 * 品类占比：食材品类维度的金额（单位：分）
 * 口径：优先用范围内已确认核算的实际金额；没有核算数据时回退为计划聚合的预估金额
 * @param {{ weekStart?: string, weeks?: number }} params 统计周数（1 / 4 / 8）
 * @returns {Promise<Array<{ categoryName: string, amount: number }>>}
 */
export function getCategoryShare(params) {
  return request.get('/stats/category-share', { params })
}

/**
 * 菜谱分布：上架菜谱按烹饪方式统计数量（不随时间范围变化）
 * @returns {Promise<Array<{ method: string, count: number }>>}
 */
export function getRecipeDistribution() {
  return request.get('/stats/recipe-distribution')
}
