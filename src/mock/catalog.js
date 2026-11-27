// R1 数据接入：把 R0 生成的菜谱目录（1019 条）适配成 mock 内部可用的「菜谱摘要 / 详情」。
// - 列表只读 index.json（轻量，约 679KB）；
// - 详情按菜品分类动态 import（10 个 chunk），首次打开某类菜谱时才下载；
// - 导入菜谱：id >= 10001、只读（管理端不可编辑），图片是 public 下的本地 WebP。
import categories from './data/categories.json'
import catalogIndex from './data/catalog/index.json'

// 导入菜谱 id 起点：与本地 40 道（id 1–40）隔离
export const IMPORTED_ID_START = 10001

// 详情 chunk 的懒加载器（Vite：按文件路径生成独立 chunk，打开菜谱详情时才加载）
const detailLoaders = import.meta.glob('./data/catalog/details/*.json')

// 菜品分类 key → 详情 chunk 文件名（两者同名：meat / vegetable / …）
const loaderByCategoryKey = {}
for (const [path, loader] of Object.entries(detailLoaders)) {
  const key = path
    .split('/')
    .pop()
    .replace(/\.json$/, '')
  loaderByCategoryKey[key] = loader
}

// 菜品分类（categories.json 里 type='dish' 的条目）按 key 建索引
const dishCategoryByKey = new Map(
  categories.filter((item) => item.type === 'dish').map((item) => [item.key, item]),
)

// 菜品分类 → 食材品类 id（导入菜谱在旧页面的「分类」列/筛选里按食材品类展示，保持 S4 页面可用）
const DISH_TO_ING_CATEGORY_ID = {
  meat: 2,
  vegetable: 1,
  aquatic: 3,
  staple: 5,
  soup: 7,
  breakfast: 4,
  drink: 7,
  dessert: 5,
  condiment: 6,
  'semi-finished': 5,
  other: 7,
}

// 食材品类 id → 名称（旧页面展示用）
const ingredientCategoryById = new Map(
  categories.filter((item) => item.type === 'ingredient').map((item) => [item.id, item]),
)

/**
 * 导入菜谱索引行 → 项目内通用的「菜谱摘要」
 * 保持与本地 recipes.json 相同的字段（id/title/cover/description/categoryId/categoryName/
 * method/difficulty/calories/timeMin/baseServings/status），额外补充来源、视频、菜品分类、
 * readOnly 等 R3 会用到的字段。
 */
function toImportedSummary(row) {
  const dish = dishCategoryByKey.get(row.categoryKey) || dishCategoryByKey.get('other')
  const categoryId = DISH_TO_ING_CATEGORY_ID[row.categoryKey] || DISH_TO_ING_CATEGORY_ID.other
  const category = ingredientCategoryById.get(categoryId)
  return {
    id: row.id,
    title: row.title,
    cover: row.cover || '',
    description: row.description || '',
    categoryId,
    categoryName: category?.name || '其他',
    dishCategoryId: dish?.id ?? null,
    dishCategoryKey: dish?.key ?? row.categoryKey,
    dishCategoryName: dish?.name || row.categoryName || '其他',
    method: row.method,
    difficulty: row.difficulty,
    difficultyStars: row.difficultyStars ?? null,
    calories: row.kcal ?? 0,
    timeMin: row.timeMin ?? 0,
    baseServings: row.baseServings || 1,
    status: 1,
    source: row.source,
    sourceId: row.sourceId,
    readOnly: true,
    hasText: Boolean(row.hasText),
    hasVideo: Boolean(row.hasVideo),
    videoBv: row.videoBv || '',
    emoji: row.emoji || '',
    tags: row.tags || [],
    mainIngredients: row.mainIngredients || [],
    kcal: row.kcal ?? null,
  }
}

// 导入菜谱摘要数组 + id 索引
export const importedSummaries = catalogIndex.map(toImportedSummary)
const importedSummaryById = new Map(importedSummaries.map((item) => [item.id, item]))

// 详情 chunk 缓存：categoryKey → 该分类下所有菜谱详情对象
const detailChunkCache = new Map()

/** 是否是导入菜谱 id */
export function isImportedRecipeId(id) {
  return Number(id) >= IMPORTED_ID_START
}

/** 按 id 取导入菜谱摘要（找不到返回 null） */
export function getImportedSummary(id) {
  return importedSummaryById.get(Number(id)) || null
}

/** 取全部导入菜谱摘要（列表接口与统计用） */
export function getAllImportedSummaries() {
  return importedSummaries
}

/**
 * 按 id 懒加载导入菜谱详情（含 ingredients/steps/sections/images）。
 * 同一菜品分类的详情只下载一次，后续走内存缓存。
 * @param {number|string} id 菜谱 id
 * @returns {Promise<object|null>}
 */
export async function loadImportedDetail(id) {
  const summary = importedSummaryById.get(Number(id))
  if (!summary) return null
  const key = summary.dishCategoryKey
  if (!detailChunkCache.has(key)) {
    const loader = loaderByCategoryKey[key]
    if (!loader) return null
    const module = await loader()
    detailChunkCache.set(key, module.default || {})
  }
  return detailChunkCache.get(key)[String(id)] || null
}

/**
 * 批量加载导入菜谱详情，返回 Map<id, 详情>（不存在的 id 会被忽略）。
 * @param {Array<number|string>} ids 菜谱 id 列表
 * @returns {Promise<Map<number, object>>}
 */
export async function loadImportedDetails(ids) {
  const detailMap = new Map()
  const wanted = [...new Set((ids || []).map(Number).filter((id) => id >= IMPORTED_ID_START))]
  for (const id of wanted) {
    const detail = await loadImportedDetail(id)
    if (detail) detailMap.set(id, detail)
  }
  return detailMap
}

/**
 * 导入菜谱详情 → mock 内部「完整菜谱」结构（与本地 recipes.json 一致，额外保留 sections/images）。
 * 说明：营养字段统一补 0（导入数据只有 kcal，无蛋白/脂肪等），避免统计/推荐出现 NaN。
 * @param {object} record details chunk 里的原始详情
 * @param {object} summary 已适配的摘要
 * @returns {object}
 */
export function toImportedRecipeDetail(record, summary) {
  const ingredients = (record.ingredients || []).map((row, index) => ({
    id: index + 1,
    recipeId: summary.id,
    ingredientId: row.ingredientId ?? null,
    name: row.name || row.standardName || '',
    standardName: row.standardName || '',
    amount: row.amount ?? null,
    unit: row.unit || '',
    amountText: row.amountText || '',
    perServings: 1,
    optional: Boolean(row.optional),
  }))
  const steps = (record.steps || []).map((row, index) => ({
    id: index + 1,
    recipeId: summary.id,
    order: row.order || index + 1,
    content: row.content || '',
    durationMin: row.durationMin || 0,
    group: row.group || '',
  }))
  return {
    ...summary,
    description: record.description || summary.description,
    calories: record.kcal ?? 0,
    timeMin: record.timeMin ?? 0,
    protein: 0,
    fat: 0,
    carb: 0,
    fiber: 0,
    sodium: 0,
    ingredients,
    steps,
    sections: record.sections || [],
    images: record.images || [],
    tools: record.tools || [],
    sourceInfo: record.sourceInfo || null,
  }
}
