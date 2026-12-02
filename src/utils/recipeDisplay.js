// 列表、抽屉和文图页共用菜谱展示口径，不修改原始菜谱数据。
import { FAMILY_RECIPE_METHODS } from './constants.js'

/** 导入星级优先；没有原星级时沿用三档难度的 2/3/4 星。 */
export function getRecipeStars(recipe) {
  const stars = Number(recipe?.difficultyStars)
  if (Number.isInteger(stars) && stars >= 1 && stars <= 5) return stars
  return [2, 3, 4][(Number(recipe?.difficulty) || 1) - 1] || 2
}

/** 只显示真正的烹饪方式，同名分类已展示时不用再贴一次。 */
export function getRecipeMethodLabel(recipe) {
  const method = recipe?.method
  const category = recipe?.dishCategoryName || recipe?.categoryName
  return FAMILY_RECIPE_METHODS.includes(method) && method !== category ? method : ''
}

/** 热量来自导入估值或本地录入；缺失或未录入不能当作零千卡。 */
export function getRecipeKcal(recipe) {
  const kcal = Number(recipe?.kcal)
  return Number.isFinite(kcal) && kcal > 0 ? kcal : null
}
