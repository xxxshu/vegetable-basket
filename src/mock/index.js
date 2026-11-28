// Mock 数据模拟器：实现 axios 的 adapter 接口 —— 把"真正发请求"这一步替换成内存数据查询。
// 业务代码（src/api/*.js → src/utils/request.js）完全无感知；
// 把环境变量 VITE_USE_MOCK 改成 false，请求就会走真实后端（业务代码零改动）。
//
// 数据字段约定（与 docs/开发文档.md 5.1 节一致）：
// - ingredient.pricePerUnit：每「计价单位」的价格（单位：分）。
//   unitBase='g' 按每 kg 计价、unitBase='ml' 按每 L 计价、unitBase='个' 按每 个计价；
// - 金额统一留到 S7 用整数运算，避免浮点误差。
import { AxiosError } from 'axios'

import { aggregateShoppingList } from '@/utils/aggregate'
import { DEFAULT_PANTRY, NUTRITION_RECOMMEND } from '@/utils/constants'
import { addDays, formatDate, getWeekStart, parseDate } from '@/utils/date'
import { deepClone } from '@/utils/deepClone'
// R6：冰箱支持自由名称，保存时按名称自动归入 7 个非调味品类（调味类直接拒绝，不纳入冰箱）
import { classifyFoodName, FOOD_CATEGORY_ID } from '@/utils/foodCategory'
import { recommendRecipes } from '@/utils/recommend'
import { canMerge, normalize, toDisplay } from '@/utils/unit'

import categories from './data/categories.json'
// R5 数据重构：全部食材按品类拆分到 8 个 JSON 文件（先分类后查找）
import ingredientsAquatic from './data/ingredients/aquatic.json'
import ingredientsCondiment from './data/ingredients/condiment.json'
import ingredientsEggMilk from './data/ingredients/egg-milk.json'
import ingredientsFruit from './data/ingredients/fruit.json'
import ingredientsMeat from './data/ingredients/meat.json'
import ingredientsOther from './data/ingredients/other.json'
import ingredientsStaple from './data/ingredients/staple.json'
import ingredientsVegetable from './data/ingredients/vegetable.json'
import users from './data/users.json'
import {
  getAllImportedSummaries,
  getImportedSummary,
  isImportedRecipeId,
  loadImportedDetail,
  toImportedRecipeDetail,
} from './catalog'

// R5：食材字典按「蔬菜/肉禽/水产/蛋奶/主食/调味/水果/其他」分文件存放；
// 菜谱构建时已先分类再匹配，前端 Mock 只需合并品类文件并保留品类 id。
const ingredientGroups = [
  ingredientsVegetable,
  ingredientsMeat,
  ingredientsAquatic,
  ingredientsEggMilk,
  ingredientsStaple,
  ingredientsCondiment,
  ingredientsFruit,
  ingredientsOther,
]
const ingredients = ingredientGroups.flatMap((group) => group.items)

// R3：自建的 40 道示范菜谱已从数据集中移除（验收意见：移除所有自建菜谱）；
// 此数组只保留「管理端新增的菜谱」，初始为空。导入目录统一从 ./catalog.js 获取。
const recipes = []

// 食材索引：按 id / 名称 / 别名查找（导入菜谱的食材行可能只有名称，没有 ingredientId）
const ingredientById = new Map(ingredients.map((item) => [item.id, item]))
const ingredientByName = new Map()
const standardNameByAlias = new Map() // 任意名称/别名 → 标准食材名
function rebuildIngredientIndex() {
  ingredientById.clear()
  ingredientByName.clear()
  standardNameByAlias.clear()
  ingredients.forEach((item) => {
    ingredientById.set(item.id, item)
    ingredientByName.set(item.name, item)
    standardNameByAlias.set(item.name, item.name)
    ;(item.aliases || []).forEach((alias) => standardNameByAlias.set(alias, item.name))
  })
}
rebuildIngredientIndex()

/** 把任意食材名/别名归一成标准名（找不到原样返回） */
function normalizeIngredientName(name) {
  return standardNameByAlias.get(String(name || '').trim()) || String(name || '').trim()
}

/** 按 id / 名称 / 别名查食材（导入菜谱的食材行可能缺少 ingredientId） */
function findIngredient(row) {
  if (!row) return null
  if (row.ingredientId) {
    const byId = ingredientById.get(Number(row.ingredientId))
    if (byId) return byId
  }
  return (
    ingredientByName.get(row.name) ||
    ingredientByName.get(row.standardName) ||
    ingredientByName.get(normalizeIngredientName(row.name)) ||
    null
  )
}

// 本地菜谱摘要：在原有 toRecipeSummary 字段基础上补充来源/只读标记与主料（R1 导入数据接入用）
function toLocalRecipeSummary(recipe) {
  const dishCategory = getLocalDishCategory(recipe.categoryId)
  return {
    ...toRecipeSummary(recipe),
    source: 'local',
    readOnly: false,
    difficultyStars: null,
    hasText: true,
    hasVideo: false,
    videoBv: '',
    // 菜品分类（R3 菜谱页筛选/展示统一口径；本地菜谱按食材品类近似映射）
    dishCategoryId: dishCategory?.id ?? null,
    dishCategoryKey: dishCategory?.key || 'other',
    dishCategoryName: dishCategory?.name || '其他',
    // 主料名（非可选、排除调料）：供「现有食材可做」判断与 R3 卡片展示，口径与导入菜谱一致
    mainIngredients: (recipe.ingredients || [])
      .filter((row) => !row.optional)
      .map((row) => ingredientById.get(Number(row.ingredientId))?.name)
      .filter(Boolean)
      .slice(0, 5),
  }
}

/** 按 id 取菜谱摘要（本地 40 道 + 导入 1019 条），找不到返回 null */
function findRecipeSummary(id) {
  const recipeId = Number(id)
  const local = recipes.find((item) => item.id === recipeId)
  if (local) return toLocalRecipeSummary(local)
  return getImportedSummary(recipeId)
}

/** 全部菜谱摘要（列表接口 / 统计分布用）：本地 + 导入 */
function getAllRecipeSummaries() {
  return [...recipes.map(toLocalRecipeSummary), ...getAllImportedSummaries()]
}

// 菜品分类（categories.type='dish'）按 key 建索引；本地菜谱没有菜品分类，按食材品类近似映射
const dishCategoryByKey = new Map(
  categories.filter((item) => item.type === 'dish').map((item) => [item.key, item]),
)
const DISH_KEY_BY_ING_CATEGORY_ID = {
  1: 'vegetable', // 蔬菜 → 素菜
  2: 'meat', // 肉禽 → 肉菜
  3: 'aquatic', // 水产 → 水产
  4: 'vegetable', // 蛋奶 → 素菜（本地 40 道里蛋类菜多为家常素菜，近似归类）
  5: 'staple', // 主食 → 主食
  6: 'condiment', // 调味 → 调料
  7: 'other', // 其他 → 其他
  8: 'vegetable', // 水果 → 素菜
}

/** 本地菜谱按食材品类近似映射菜品分类（R3 菜谱页统一按菜品分类筛选） */
function getLocalDishCategory(categoryId) {
  const dish = dishCategoryByKey.get(DISH_KEY_BY_ING_CATEGORY_ID[Number(categoryId)] || 'other')
  return dish || dishCategoryByKey.get('other')
}

// 模拟 token 前缀：mock 环境没有真服务端 session，用 "mock-token-用户名" 让刷新页面后仍能找回用户
const MOCK_TOKEN_PREFIX = 'mock-token-'

// 模拟网络延迟（毫秒）：保留"请求需要时间"的真实体感，便于后面验证 loading 态
const MOCK_DELAY = 200

// 错误注入时使用的提示文案：与开发文档 5.2 节的错误码约定对应
const MOCK_MESSAGES = {
  401: '登录已过期，请重新登录',
  403: '没有权限访问该资源',
  500: '服务器开小差了，请稍后重试',
}

// ---------- 认证接口用到的工具（S2）----------

// 业务错误：HTTP 200 + code != 0（如密码错误），走响应拦截器的业务失败分支
function businessError(code, message) {
  const error = new Error(message)
  error.businessCode = code
  throw error
}

// HTTP 错误：真正返回非 2xx（如 token 失效的 401），走响应拦截器的错误分支
function httpError(status, message) {
  const error = new Error(message)
  error.httpStatus = status
  throw error
}

// 解析请求体：axios 默认把对象转成 JSON 字符串，这里同时兼容对象与字符串两种形态
function parseBody(config) {
  if (!config.data) return {}
  if (typeof config.data === 'string') {
    try {
      return JSON.parse(config.data)
    } catch {
      return {}
    }
  }
  return config.data
}

// 从请求头取 token：兼容 AxiosHeaders 实例（有 get 方法）与普通对象
function getBearerToken(config) {
  const headers = config.headers || {}
  const authorization =
    typeof headers.get === 'function' ? headers.get('Authorization') : headers.Authorization
  if (!authorization) return ''
  return String(authorization).replace(/^Bearer\s+/i, '')
}

// 只返回前端需要的字段：密码绝对不能出现在响应里
function toUserInfo(user) {
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    avatar: user.avatar,
    role: user.role,
  }
}

// 从请求头 token 反查当前 mock 用户：用于区分家庭用户 / 管理员的数据范围
function getCurrentMockUser(config) {
  const token = getBearerToken(config)
  if (!token.startsWith(MOCK_TOKEN_PREFIX)) return null
  const username = token.slice(MOCK_TOKEN_PREFIX.length)
  return users.find((item) => item.username === username) || null
}
// 数值兜底：导入菜谱的 timeMin/calories 可能为 0（缺数据），排序时不能出现 NaN
function numeric(value) {
  return Number(value) || 0
}
const SORTERS = {
  default: (a, b) => a.id - b.id,
  'time-asc': (a, b) => numeric(a.timeMin) - numeric(b.timeMin),
  'time-desc': (a, b) => numeric(b.timeMin) - numeric(a.timeMin),
  'calories-asc': (a, b) => numeric(a.calories) - numeric(b.calories),
  'calories-desc': (a, b) => numeric(b.calories) - numeric(a.calories),
}

/** 把查询参数里的布尔值统一成 true/false（URL 参数是字符串） */
function toBooleanParam(value) {
  return value === true || value === 1 || value === '1' || value === 'true'
}

/**
 * 当前库存里有货的食材名集合（含别名），供「现有食材可做」筛选
 * R6：库存允许自由名称 —— 能匹配字典的条目继续按标准名/别名入集合；
 *     字典外的自由名称只有名字本身能参与匹配（菜谱主料都是标准名，通常匹配不上，属于预期）
 */
function getPantryNameSet() {
  const names = new Set()
  pantryItems.forEach((row) => {
    // 数量为 0 的库存视为没货，不参与「现有食材可做」
    if (numeric(row.amount) <= 0) return
    const ingredient = row.ingredientId ? ingredientById.get(Number(row.ingredientId)) : null
    // 字典匹配到的条目：加入标准名与别名，保证与菜谱主料同一口径
    if (ingredient) {
      names.add(ingredient.name)
      ;(ingredient.aliases || []).forEach((alias) => names.add(alias))
    }
    // 自由名称条目：把用户输入的名字也加入集合（规范化后仍找不到就保留原样）
    const rawName = String(row.name || '').trim()
    if (rawName) names.add(normalizeIngredientName(rawName))
  })
  return names
}

/** 「现有食材可做」：菜谱主料全部能在当前库存中找到 */
function filterRecipesByStock(list) {
  const pantryNames = getPantryNameSet()
  return list.filter((recipe) => {
    const required = (recipe.mainIngredients || [])
      .map((name) => normalizeIngredientName(name))
      .filter(Boolean)
    if (required.length === 0) return false
    return required.every((name) => pantryNames.has(name))
  })
}

// 列表只返回卡片需要的字段：完整配方与步骤由 GET /recipes/:id 提供（S4）
function toRecipeSummary(recipe) {
  // 品类名用于卡片标签展示（列表里只存 categoryId，这里 join 出名称）
  const categoryName = categories.find((item) => item.id === recipe.categoryId)?.name || ''
  return {
    id: recipe.id,
    title: recipe.title,
    cover: recipe.cover,
    description: recipe.description,
    categoryId: recipe.categoryId,
    categoryName,
    method: recipe.method,
    difficulty: recipe.difficulty,
    calories: recipe.calories,
    timeMin: recipe.timeMin,
    baseServings: recipe.baseServings,
    status: recipe.status,
  }
}

// 菜谱列表 handler：模拟后端完成「只取上架 + 关键词/方式/品类/难度筛选 + 排序 + 分页」
// R1 起数据源 = 本地 40 道 + 导入 1019 条；新增 stockOnly（现有食材可做）/ hasVideo 过滤参数
function getRecipeListHandler(config) {
  const params = config.params || {}
  // URL 查询参数都是字符串，这里统一转成数字后再比较
  const page = Number(params.page) || 1
  const pageSize = Number(params.pageSize) || 10
  const keyword = String(params.keyword || '').trim()
  const method = String(params.method || '')
  const categoryId =
    params.categoryId === undefined || params.categoryId === '' ? null : Number(params.categoryId)
  const difficulty =
    params.difficulty === undefined || params.difficulty === '' ? null : Number(params.difficulty)
  const stockOnly = toBooleanParam(params.stockOnly)
  const hasVideoFilter =
    params.hasVideo === undefined || params.hasVideo === '' ? null : toBooleanParam(params.hasVideo)
  const dishCategoryId =
    params.dishCategoryId === undefined || params.dishCategoryId === ''
      ? null
      : Number(params.dishCategoryId)

  // 数据范围：家庭用户只看已上架（status=1）；管理员默认看全部，可用 status 参数再筛
  const currentUser = getCurrentMockUser(config)
  const isAdmin = currentUser?.role === 'admin'
  const statusParam =
    params.status === undefined || params.status === '' ? null : Number(params.status)
  let list = getAllRecipeSummaries()
  if (statusParam !== null) list = list.filter((recipe) => recipe.status === statusParam)
  else if (!isAdmin) list = list.filter((recipe) => recipe.status === 1)

  // 关键词：标题或简介包含即命中（转小写比较，兼容英文关键词）
  if (keyword) {
    const lowerKeyword = keyword.toLowerCase()
    list = list.filter(
      (recipe) =>
        recipe.title.toLowerCase().includes(lowerKeyword) ||
        recipe.description.toLowerCase().includes(lowerKeyword),
    )
  }

  // 烹饪方式：精确匹配（如"炒"）；导入菜谱映射不到的归「其他」
  if (method) list = list.filter((recipe) => recipe.method === method)

  // 品类 / 难度：数字精确匹配（categoryId=食材品类；dishCategoryId=菜品分类，R3 菜谱页用）
  if (categoryId !== null) list = list.filter((recipe) => recipe.categoryId === categoryId)
  if (dishCategoryId !== null) {
    list = list.filter((recipe) => recipe.dishCategoryId === dishCategoryId)
  }
  if (difficulty !== null) list = list.filter((recipe) => recipe.difficulty === difficulty)

  // 视频可用 / 现有食材可做（R3 的 Switch 会用到；R1 先提供接口能力）
  if (hasVideoFilter !== null) {
    list = list.filter((recipe) => Boolean(recipe.hasVideo) === hasVideoFilter)
  }
  if (stockOnly) list = filterRecipesByStock(list)

  // 排序：未知 sort 值回退默认按 id 升序，避免脏参数导致列表乱序
  list = [...list].sort(SORTERS[params.sort] || SORTERS.default)

  // 分页：先算 total 再截取当前页；返回给前端的是"卡片摘要"而非完整配方
  const total = list.length
  const start = (page - 1) * pageSize
  const pageList = list.slice(start, start + pageSize)
  return { list: pageList, total, page, pageSize }
}

// ---------- 菜谱详情 handler（S4；收藏功能已在 R3 验收整改中移除）----------

// 详情：本地菜谱返回完整配方（食材 join 名称/基准单位）；导入菜谱按分类懒加载详情 chunk
async function getRecipeDetailHandler(config, routeParams) {
  const recipeId = Number(routeParams.id)

  // 导入菜谱：index 摘要 + 懒加载详情，映射成旧页面认识的完整菜谱结构
  if (isImportedRecipeId(recipeId)) {
    const summary = getImportedSummary(recipeId)
    if (!summary) httpError(404, '菜谱不存在或已下架')
    const record = await loadImportedDetail(recipeId)
    if (!record) httpError(404, '菜谱详情加载失败')
    return toImportedRecipeDetail(record, summary)
  }

  const recipe = recipes.find((item) => item.id === recipeId)
  const isAdmin = getCurrentMockUser(config)?.role === 'admin'
  // 管理员需要编辑下架菜谱，允许查看；家庭用户只看上架菜谱
  if (!recipe || (!isAdmin && recipe.status !== 1)) httpError(404, '菜谱不存在或已下架')

  const categoryName = categories.find((item) => item.id === recipe.categoryId)?.name || ''
  const localDishCategory = getLocalDishCategory(recipe.categoryId)
  const detailIngredients = recipe.ingredients.map((row) => {
    const ingredient = ingredients.find((item) => item.id === row.ingredientId)
    return {
      ...row,
      name: ingredient?.name || '',
      unitBase: ingredient?.unitBase || '',
    }
  })
  return {
    ...recipe,
    categoryName,
    // R3：本地菜谱也补上菜品分类，保证列表卡片与详情抽屉展示口径一致
    dishCategoryId: localDishCategory?.id ?? null,
    dishCategoryKey: localDishCategory?.key || 'other',
    dishCategoryName: localDishCategory?.name || '其他',
    ingredients: detailIngredients,
    // 本地菜谱没有原始 Markdown 分节/配图（R3 抽屉用 steps 兜底渲染文图做法）
    sections: [],
    images: [],
    tools: [],
    source: 'local',
    readOnly: false,
    hasText: true,
    hasVideo: false,
    videoBv: '',
  }
}

// ---------- 菜谱详情 handler（S4；收藏功能已在 R3 验收整改中移除）----------

// ---------- 字典接口 handler（S5 建立，S9 扩展管理端增删改）----------

// 分类类型：ingredient=食材品类（菜谱分类/采购分组）、method=烹饪方式、dish=菜品分类（R1 起）
const CATEGORY_TYPES = ['ingredient', 'method', 'dish']

/**
 * 分类查询：
 * - 不传 page → 返回数组（菜谱筛选、编辑页下拉等字典场景，保持旧结构）
 * - 传 page → 返回分页对象（管理端分类管理页 ProTable 用）
 * @param {object} config axios 配置（params: type / keyword / page / pageSize）
 */
function getCategoriesHandler(config) {
  const params = config.params || {}
  const type = params.type
  const keyword = String(params.keyword || '').trim()

  let list = categories.filter((item) => (type ? item.type === type : true))
  if (keyword) list = list.filter((item) => item.name.includes(keyword))

  if (params.page !== undefined && params.page !== '') return paginateList(list, params)
  return list
}

// 分类重名校验：同一 type 下不允许重名（编辑时排除自己）
function ensureCategoryNameUnique(name, type, excludeId) {
  const duplicated = categories.some(
    (item) => item.type === type && item.name === name && item.id !== Number(excludeId),
  )
  if (duplicated) businessError(400, `分类「${name}」已存在`)
}

// 生成分类 id：食材品类 1-99 段、烹饪方式 101+ 段、菜品分类 201+ 段
function nextCategoryId(type) {
  const sameType = categories.filter((item) => item.type === type)
  const floor = type === 'method' ? 100 : type === 'dish' ? 200 : 0
  return sameType.reduce((max, item) => Math.max(max, item.id), floor) + 1
}

// 新增分类
function createCategoryHandler(config) {
  const body = parseBody(config)
  const name = String(body.name || '').trim()
  const type = String(body.type || '')
  if (!name) businessError(400, '分类名称不能为空')
  if (!CATEGORY_TYPES.includes(type)) businessError(400, '分类类型不合法')
  ensureCategoryNameUnique(name, type)

  const item = {
    id: nextCategoryId(type),
    name,
    type,
    sort: Math.max(0, Math.round(Number(body.sort) || 0)),
  }
  categories.push(item)
  return item
}

// 编辑分类：类型不允许改（已有数据引用它）；烹饪方式改名时联动更新菜谱 method 字段
function updateCategoryHandler(config, routeParams) {
  const item = categories.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '分类不存在')

  const body = parseBody(config)
  if (body.type && body.type !== item.type) businessError(400, '分类类型创建后不可修改')

  const name = String(body.name ?? item.name).trim()
  if (!name) businessError(400, '分类名称不能为空')
  ensureCategoryNameUnique(name, item.type, item.id)

  // 烹饪方式在菜谱里以名称字符串存储（recipe.method），改名时要同步历史菜谱，避免数据对不上
  if (item.type === 'method' && name !== item.name) {
    recipes.forEach((recipe) => {
      if (recipe.method === item.name) recipe.method = name
    })
    // R1：导入菜谱的摘要分类名也要同步，否则列表筛选/展示会与实际数据对不上
    getAllImportedSummaries().forEach((summary) => {
      if (summary.method === item.name) summary.method = name
    })
  }
  // 菜品分类改名：同步导入菜谱摘要上的分类名（R3 卡片展示用）
  if (item.type === 'dish' && name !== item.name) {
    getAllImportedSummaries().forEach((summary) => {
      if (summary.dishCategoryId === item.id) summary.dishCategoryName = name
    })
  }
  item.name = name
  if (body.sort !== undefined) item.sort = Math.max(0, Math.round(Number(body.sort) || 0))
  return item
}

// 删除分类：被食材/菜谱引用时拒绝，避免出现"分类不存在"的脏数据
function deleteCategoryHandler(config, routeParams) {
  const item = categories.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '分类不存在')

  if (item.type === 'method') {
    const used = recipes.some((recipe) => recipe.method === item.name)
    if (used) businessError(400, '该烹饪方式已被菜谱使用，不能删除')
  } else if (item.type === 'dish') {
    // 菜品分类被导入菜谱引用时不允许删除（导入数据只读，分类应保持稳定）
    const usedByImported = getAllImportedSummaries().some(
      (summary) => summary.dishCategoryId === item.id,
    )
    if (usedByImported) businessError(400, '该菜品分类已被导入菜谱使用，不能删除')
  } else {
    const usedByIngredient = ingredients.some((row) => row.categoryId === item.id)
    const usedByRecipe =
      recipes.some((row) => row.categoryId === item.id) ||
      getAllImportedSummaries().some((summary) => summary.categoryId === item.id)
    if (usedByIngredient || usedByRecipe) businessError(400, '该品类下还有食材或菜谱，不能删除')
  }

  categories.splice(categories.indexOf(item), 1)
  return { id: item.id }
}

/**
 * 食材查询：
 * - 不传 page → 返回数组（菜谱编辑/采购聚合等字典场景）
 * - 传 page → 返回分页对象（管理端食材字典页 ProTable 用）
 * 支持 keyword（名称/别名）与 categoryId 过滤；额外 join 出 categoryName 方便管理页展示。
 */
function getIngredientsHandler(config) {
  const params = config.params || {}
  const keyword = String(params.keyword || '').trim()
  const categoryId =
    params.categoryId === undefined || params.categoryId === '' ? null : Number(params.categoryId)

  let list = ingredients
  if (keyword) {
    list = list.filter(
      (item) =>
        item.name.includes(keyword) ||
        (item.aliases || []).some((alias) => alias.includes(keyword)),
    )
  }
  if (categoryId !== null) list = list.filter((item) => item.categoryId === categoryId)

  // join 品类名：管理端表格直接展示，字典调用方多一个字段也无影响
  const rows = list.map((item) => ({
    ...item,
    categoryName: categories.find((category) => category.id === item.categoryId)?.name || '其他',
  }))
  if (params.page !== undefined && params.page !== '') return paginateList(rows, params)
  return rows
}

// 食材重名校验
function ensureIngredientNameUnique(name, excludeId) {
  const duplicated = ingredients.some((item) => item.name === name && item.id !== Number(excludeId))
  if (duplicated) businessError(400, `食材「${name}」已存在`)
}

// 别名归一：支持数组，也支持管理页输入的「逗号/顿号分隔字符串」
function normalizeAliases(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  if (typeof value === 'string') {
    return value
      .split(/[,，、]/)
      .map((item) => item.trim())
      .filter(Boolean)
  }
  return []
}

// 校验并整理食材表单（新增/编辑共用）
function normalizeIngredientPayload(body, currentItem) {
  const name = String(body.name ?? currentItem?.name ?? '').trim()
  if (!name) businessError(400, '食材名称不能为空')
  ensureIngredientNameUnique(name, currentItem?.id)

  const categoryId = Number(body.categoryId ?? currentItem?.categoryId)
  const category = categories.find((item) => item.id === categoryId && item.type === 'ingredient')
  if (!category) businessError(400, '请选择食材品类')

  const unitBase = String(body.unitBase ?? currentItem?.unitBase ?? 'g')
  if (!['g', 'ml', '个'].includes(unitBase)) businessError(400, '基准单位只能是 g / ml / 个')
  // 已被菜谱引用的食材不能改基准单位：菜谱用量按旧单位存，改了口径会导致聚合结果错误
  if (currentItem && unitBase !== currentItem.unitBase) {
    const referenced = recipes.some((recipe) =>
      recipe.ingredients.some((row) => row.ingredientId === currentItem.id),
    )
    if (referenced) businessError(400, '该食材已被菜谱引用，不能修改基准单位')
  }

  // 单价：每计价单位的价格（分）——g/ml 按每 1000 单位、个按每个
  const pricePerUnit = Math.round(Number(body.pricePerUnit ?? currentItem?.pricePerUnit ?? 0))
  if (!Number.isFinite(pricePerUnit) || pricePerUnit < 0) businessError(400, '单价不能为负数')

  const shelfLifeDays = Math.round(Number(body.shelfLifeDays ?? currentItem?.shelfLifeDays ?? 7))
  if (!(shelfLifeDays >= 1 && shelfLifeDays <= 3650)) {
    businessError(400, '保质期需在 1-3650 天之间')
  }

  const aliases =
    body.aliases === undefined ? currentItem?.aliases || [] : normalizeAliases(body.aliases)

  return { name, categoryId, unitBase, pricePerUnit, aliases, shelfLifeDays }
}

// 新增食材（新食材默认没有历史引用，可以自由选基准单位）
function createIngredientHandler(config) {
  const payload = normalizeIngredientPayload(parseBody(config))
  const item = { id: nextId(ingredients), ...payload }
  ingredients.push(item)
  rebuildIngredientIndex()
  return item
}

// 编辑食材
function updateIngredientHandler(config, routeParams) {
  const item = ingredients.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '食材不存在')
  Object.assign(item, normalizeIngredientPayload(parseBody(config), item))
  rebuildIngredientIndex()
  return item
}

// 删除食材：被菜谱 / 库存 / 采购核算引用时拒绝删除
function deleteIngredientHandler(config, routeParams) {
  const item = ingredients.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '食材不存在')

  const usedByRecipe = recipes.some((recipe) =>
    recipe.ingredients.some((row) => row.ingredientId === item.id),
  )
  if (usedByRecipe) businessError(400, '该食材已被菜谱使用，不能删除')
  if (pantryItems.some((row) => row.ingredientId === item.id)) {
    businessError(400, '该食材还有库存记录，请先删除库存')
  }
  const usedByShopping = shoppingLists.some((list) => {
    const rows = list.groups.flatMap((group) => group.items)
    return [...rows, ...list.unmergeableGroup.items].some((row) => row.ingredientId === item.id)
  })
  const usedByAccount = shoppingAccounts.some((account) =>
    account.items.some((row) => row.ingredientId === item.id),
  )
  if (usedByShopping || usedByAccount) businessError(400, '该食材已被采购/核算清单使用，不能删除')

  ingredients.splice(ingredients.indexOf(item), 1)
  rebuildIngredientIndex()
  return { id: item.id }
}

// ---------- 菜谱 CRUD handler（S5，直接操作内存数组让增删改真的生效）----------

// 取列表里下一个可用 id（现有最大值 + 1）
function nextId(list) {
  return list.reduce((max, item) => Math.max(max, item.id), 0) + 1
}

/**
 * 通用分页：管理端列表接口传了 page 参数时返回分页对象，未传时由各 handler 返回完整数组
 * （保持字典下拉接口 GET /categories、GET /ingredients 的旧返回结构不变）
 * @param {object[]} list 完整列表
 * @param {object} params 查询参数（page / pageSize）
 * @returns {{ list: object[], total: number, page: number, pageSize: number }}
 */
function paginateList(list, params = {}) {
  // 页码/每页条数都做兜底，非法值按第 1 页、每页 10 条处理
  const page = Math.max(1, Number(params.page) || 1)
  const pageSize = Math.max(1, Number(params.pageSize) || 10)
  const start = (page - 1) * pageSize
  return { list: list.slice(start, start + pageSize), total: list.length, page, pageSize }
}

// 取所有菜谱配方行 / 步骤行里的下一个可用 id（保证新增行不与旧行冲突）
function nextGlobalRowId(key) {
  let max = 0
  recipes.forEach((recipe) => {
    recipe[key].forEach((row) => {
      max = Math.max(max, row.id)
    })
  })
  return max + 1
}

// 校验并整理菜谱表单（新增/编辑共用）：返回基础字段 + 配方行/步骤行
function normalizeRecipePayload(body) {
  const title = String(body.title || '').trim()
  if (!title) businessError(400, '菜谱名称不能为空')
  if (!body.categoryId) businessError(400, '请选择菜谱分类')
  if (!body.method) businessError(400, '请选择烹饪方式')
  if (!body.difficulty) businessError(400, '请选择难度')

  const ingredientsInput = Array.isArray(body.ingredients) ? body.ingredients : []
  if (ingredientsInput.length === 0) businessError(400, '至少需要一条食材')
  const ingredientRows = ingredientsInput.map((row, index) => {
    if (!row.ingredientId) businessError(400, `第 ${index + 1} 行食材未选择`)
    if (!(Number(row.amount) > 0)) businessError(400, `第 ${index + 1} 行食材用量必须大于 0`)
    return {
      ingredientId: Number(row.ingredientId),
      amount: Number(row.amount),
      unit: row.unit || 'g',
      perServings: Number(body.baseServings) || 2,
      optional: Boolean(row.optional),
    }
  })

  const stepsInput = Array.isArray(body.steps) ? body.steps : []
  if (stepsInput.length === 0) businessError(400, '至少需要一个步骤')
  const stepRows = stepsInput.map((step, index) => {
    const content = String(step.content || '').trim()
    if (!content) businessError(400, `第 ${index + 1} 步内容不能为空`)
    return { order: index + 1, content, durationMin: Number(step.durationMin) || 0 }
  })

  return {
    base: {
      title,
      cover: body.cover || '',
      description: String(body.description || '').trim(),
      categoryId: Number(body.categoryId),
      method: body.method,
      difficulty: Number(body.difficulty),
      calories: Number(body.calories) || 0,
      protein: Number(body.protein) || 0,
      fat: Number(body.fat) || 0,
      carb: Number(body.carb) || 0,
      fiber: Number(body.fiber) || 0,
      sodium: Number(body.sodium) || 0,
      timeMin: Number(body.timeMin) || 0,
      baseServings: Number(body.baseServings) || 2,
      status: Number(body.status) === 0 ? 0 : 1,
    },
    ingredientRows,
    stepRows,
  }
}

// 把「基础字段 + 配方行/步骤行」组装成完整菜谱对象（分配行 id）
function buildRecipe(id, payload) {
  let ingredientRowId = nextGlobalRowId('ingredients')
  let stepRowId = nextGlobalRowId('steps')
  return {
    id,
    ...payload.base,
    ingredients: payload.ingredientRows.map((row) => ({
      id: ingredientRowId++,
      recipeId: id,
      ...row,
    })),
    steps: payload.stepRows.map((row) => ({
      id: stepRowId++,
      recipeId: id,
      ...row,
    })),
  }
}

// 新增菜谱：push 进内存数组，列表立刻能查到
function createRecipeHandler(config) {
  const payload = normalizeRecipePayload(parseBody(config))
  const recipe = buildRecipe(nextId(recipes), payload)
  recipes.push(recipe)
  return recipe
}

// 更新菜谱：替换内存数组里的那一条（配方行/步骤行重新生成）
function updateRecipeHandler(config, routeParams) {
  // R1：导入菜谱只读——数据来自构建脚本，管理端不允许改（R7 会在 UI 上禁用按钮）
  if (isImportedRecipeId(routeParams.id)) {
    businessError(403, '导入菜谱为只读，请在 R0 数据构建脚本中维护')
  }
  const index = recipes.findIndex((item) => item.id === Number(routeParams.id))
  if (index < 0) httpError(404, '菜谱不存在')
  const payload = normalizeRecipePayload(parseBody(config))
  const recipe = buildRecipe(recipes[index].id, payload)
  recipes.splice(index, 1, recipe)
  return recipe
}

// 删除菜谱：从内存数组移除
function deleteRecipeHandler(config, routeParams) {
  if (isImportedRecipeId(routeParams.id)) {
    businessError(403, '导入菜谱为只读，不能删除')
  }
  const index = recipes.findIndex((item) => item.id === Number(routeParams.id))
  if (index < 0) httpError(404, '菜谱不存在')
  const [removed] = recipes.splice(index, 1)
  return { id: removed.id }
}

// 更新上下架状态
function updateRecipeStatusHandler(config, routeParams) {
  if (isImportedRecipeId(routeParams.id)) {
    businessError(403, '导入菜谱为只读，不能修改上下架状态')
  }
  const recipe = recipes.find((item) => item.id === Number(routeParams.id))
  if (!recipe) httpError(404, '菜谱不存在')
  const body = parseBody(config)
  recipe.status = Number(body.status) === 0 ? 0 : 1
  return { id: recipe.id, status: recipe.status }
}

// ---------- 一周计划 mock（S6）----------

// 内存数据：plans 一周一条；planItems 是格子里的菜（对应数据模型的 meal_plan / meal_plan_item）
const plans = []
const planItems = []
let planSeedId = 1
let planItemSeedId = 1

// 餐次排序权重：同一天内按 早餐 → 午餐 → 晚餐 排列
const MEAL_ORDER = { breakfast: 0, lunch: 1, dinner: 2 }

// 找某一周的计划，没有就创建（新增计划项时用）
function ensurePlan(weekStart) {
  let plan = plans.find((item) => item.weekStart === weekStart)
  if (!plan) {
    plan = { id: planSeedId++, familyId: 1, weekStart, budgetFen: null }
    plans.push(plan)
  }
  return plan
}

// 规划/统计用的导入菜谱详情缓存（id → 完整菜谱），避免同一个详情 chunk 被重复动态 import
const planningRecipeCache = new Map()

/**
 * 取「可用于计算」的完整菜谱：本地菜谱直接返回；导入菜谱懒加载详情并缓存。
 * @param {number|string} recipeId 菜谱 id
 * @returns {Promise<object|null>}
 */
async function ensurePlanningRecipe(recipeId) {
  const id = Number(recipeId)
  const local = recipes.find((item) => item.id === id)
  if (local) return local
  if (!isImportedRecipeId(id)) return null
  if (planningRecipeCache.has(id)) return planningRecipeCache.get(id)
  const summary = getImportedSummary(id)
  if (!summary) return null
  const record = await loadImportedDetail(id)
  if (!record) return null
  const detail = toImportedRecipeDetail(record, summary)
  planningRecipeCache.set(id, detail)
  return detail
}

/** 批量确保导入菜谱详情已加载（计划/采购/统计在计算前调用） */
async function ensurePlanningRecipes(recipeIds) {
  const unique = [...new Set((recipeIds || []).map(Number))]
  for (const id of unique) await ensurePlanningRecipe(id)
}

/** 同步取已缓存的完整菜谱（本地 + 已加载的导入详情）；未加载返回 null */
function findPlanningRecipeSync(recipeId) {
  const id = Number(recipeId)
  return recipes.find((item) => item.id === id) || planningRecipeCache.get(id) || null
}

// 计算某道菜「每份」的预估成本（分）：
// 食材用量 × 每计价单位价格；g/ml 的 pricePerUnit 是"每 1000 单位"价格，需要 /1000
// R1：导入菜谱的食材可能只有名称、用量可能缺失（按需购买）→ 跳过无用量/不可换算的食材；
// 一行都算不出来时返回 null，调用方按「成本未知」处理，避免把 0 当成免费菜。
function calcRecipeCostFenByServing(recipe) {
  if (!recipe) return null
  let totalFen = 0
  let pricedCount = 0
  recipe.ingredients.forEach((row) => {
    const ingredient = findIngredient(row)
    if (!ingredient) return
    const amount = Number(row.amount)
    if (!(amount > 0)) return
    if (!canMerge(row.unit, ingredient.unitBase)) return
    const normalized = normalize(amount, row.unit)
    const price = Number(ingredient.pricePerUnit) || 0
    if (ingredient.unitBase === 'g' || ingredient.unitBase === 'ml') {
      totalFen += (price * normalized.amount) / 1000
    } else {
      totalFen += price * normalized.amount
    }
    pricedCount += 1
  })
  if (pricedCount === 0) return null
  return Math.round(totalFen / (recipe.baseServings || 1))
}

// 计划项返回给前端：join 菜谱摘要 + 每份成本（右栏汇总用）
function toPlanItemResponse(item) {
  const fullRecipe = findPlanningRecipeSync(item.recipeId)
  const summary = findRecipeSummary(item.recipeId)
  const costFen = calcRecipeCostFenByServing(fullRecipe)
  return {
    id: item.id,
    date: item.date,
    mealType: item.mealType,
    recipeId: item.recipeId,
    servings: item.servings,
    // 每份成本（分）：成本未知时为 0（R4 会在计划页显示"成本未知"覆盖率）
    unitCostFen: costFen ?? 0,
    costKnown: costFen !== null,
    recipe: summary
      ? {
          id: summary.id,
          title: summary.title,
          cover: summary.cover,
          calories: summary.calories,
          method: summary.method,
          difficulty: summary.difficulty,
          timeMin: summary.timeMin,
          baseServings: summary.baseServings,
          source: summary.source,
          hasVideo: summary.hasVideo,
          hasText: summary.hasText,
        }
      : { id: item.recipeId, title: '菜谱已删除', cover: '', calories: 0 },
  }
}

// 种子上周计划：让「复制上周」一进页面就能验收（日期相对"今天"动态生成）
// R3：自建菜谱已移除，上周种子改用导入目录里的真实菜谱（按标题查找 id，找不到则跳过）
function seedLastWeekPlan() {
  const currentWeekStart = getWeekStart(new Date())
  const lastWeekStart = addDays(currentWeekStart, -7)
  const plan = ensurePlan(lastWeekStart)
  const seedItems = [
    { offset: 0, mealType: 'breakfast', title: '小米粥' },
    { offset: 0, mealType: 'dinner', title: '红烧鱼' },
    { offset: 1, mealType: 'lunch', title: '西红柿炒鸡蛋' },
    { offset: 2, mealType: 'dinner', title: '清蒸鲈鱼' },
    { offset: 3, mealType: 'lunch', title: '宫保鸡丁' },
    { offset: 4, mealType: 'dinner', title: '水煮肉片' },
  ]
  seedItems.forEach((item, index) => {
    const recipe = getAllImportedSummaries().find((row) => row.title === item.title)
    if (!recipe) return
    planItems.push({
      id: planItemSeedId++,
      planId: plan.id,
      date: addDays(lastWeekStart, item.offset),
      mealType: item.mealType,
      recipeId: recipe.id,
      servings: 2,
      sort: index,
    })
  })
}
seedLastWeekPlan()

// 查询某一周计划：按日期 + 餐次排序返回（导入菜谱先补详情，保证每份成本可算）
// R4：返回本周预算（计划未单独设置时继承家庭周预算；计划预算只影响推荐/展示，不回写家庭设置）
async function getPlanHandler(config) {
  const weekStart = String(config.params?.weekStart || getWeekStart(new Date()))
  const plan = plans.find((item) => item.weekStart === weekStart)
  const items = plan ? planItems.filter((item) => item.planId === plan.id) : []
  await ensurePlanningRecipes(items.map((item) => item.recipeId))
  const sorted = [...items].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (MEAL_ORDER[a.mealType] ?? 0) - (MEAL_ORDER[b.mealType] ?? 0) ||
      a.id - b.id,
  )
  return {
    weekStart,
    budgetFen: plan?.budgetFen ?? family.weekBudgetFen,
    items: sorted.map(toPlanItemResponse),
  }
}

// 添加计划项：定位到某一周 + 某一天 + 某一餐
async function addPlanItemHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || '').trim()
  if (!weekStart) businessError(400, '缺少周起始日期')
  if (!body.date || !body.mealType || !body.recipeId) businessError(400, '计划项参数不完整')
  if (!['breakfast', 'lunch', 'dinner'].includes(body.mealType)) businessError(400, '餐次不合法')

  // R4：只允许安排本周、今天及以后的日期（前端禁用过去格子，mock 再做一次服务端校验）
  const today = formatDate(new Date())
  const currentWeekStart = getWeekStart(new Date())
  const date = String(body.date)
  if (weekStart !== currentWeekStart) businessError(400, '只能安排本周的计划')
  if (date < today) businessError(400, '不能安排过去的日期')
  if (date < weekStart || date > addDays(weekStart, 6)) businessError(400, '日期不在本周内')

  const summary = findRecipeSummary(body.recipeId)
  if (!summary) httpError(404, '菜谱不存在')

  const plan = ensurePlan(weekStart)
  const item = {
    id: planItemSeedId++,
    planId: plan.id,
    date,
    mealType: body.mealType,
    recipeId: Number(body.recipeId),
    // 份数限制在 1-10，和前端 el-input-number 保持一致
    servings: Math.max(1, Math.min(10, Number(body.servings) || 1)),
    sort: planItems.filter((row) => row.planId === plan.id).length,
  }
  planItems.push(item)
  // 导入菜谱：先把详情加载进缓存，返回的每份成本才不会是未知
  await ensurePlanningRecipe(item.recipeId)
  return toPlanItemResponse(item)
}

// 修改计划项（S6 主要改份数；导入菜谱同样先补详情）
async function updatePlanItemHandler(config, routeParams) {
  const item = planItems.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '计划项不存在')
  const body = parseBody(config)
  if (body.servings !== undefined) {
    item.servings = Math.max(1, Math.min(10, Number(body.servings) || 1))
  }
  await ensurePlanningRecipe(item.recipeId)
  return toPlanItemResponse(item)
}

// 删除计划项
function deletePlanItemHandler(config, routeParams) {
  const index = planItems.findIndex((row) => row.id === Number(routeParams.id))
  if (index < 0) httpError(404, '计划项不存在')
  const [removed] = planItems.splice(index, 1)
  return { id: removed.id }
}

// 修改本周预算（R4）：只写当前计划，不回写家庭设置；默认值仍来自家庭周预算
function updatePlanBudgetHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || '').trim()
  if (!weekStart) businessError(400, '缺少周起始日期')
  const budgetFen = Math.round(Number(body.budgetFen))
  if (!Number.isFinite(budgetFen) || budgetFen < 0) businessError(400, '周预算不能为负数')

  const plan = ensurePlan(weekStart)
  plan.budgetFen = budgetFen
  return { weekStart, budgetFen }
}

// ---------- 采购清单 + 核算清单 mock（S7 重构）----------

// 内存数据：pantryItems 库存（S9 扩展增删改）、shoppingLists 采购清单、shoppingAccounts 核算清单、expenses 支出
const pantryItems = []
const shoppingLists = []
const shoppingAccounts = []
const expenses = []
let pantrySeedId = 1
let shoppingSeedId = 1
let shoppingItemSeedId = 1
let shoppingAccountSeedId = 1
let shoppingAccountItemSeedId = 1
let expenseSeedId = 1

// 演示用历史支出种子（S8 统计图表用）：预置近 7 周支出，让「近 4 / 近 8 周支出趋势」一进页面就有数据。
// 注意：当前周不预置，保留 S7「确认核算后才写支出」的验收路径（当前周支出 = 0，确认核算后再 +1 条）。
const EXPENSE_DEMO_AMOUNTS = [28600, 31250, 25800, 30120, 27400, 29500, 26300]

// 生成历史支出：index=0 表示上一周（周日在周内核算），依次往前推 7 周
function seedDemoExpenses() {
  const currentWeekStart = getWeekStart(new Date())
  EXPENSE_DEMO_AMOUNTS.forEach((amountFen, index) => {
    const weekStart = addDays(currentWeekStart, -(index + 1) * 7)
    expenses.push({
      id: expenseSeedId++,
      familyId: 1,
      date: addDays(weekStart, 6),
      amountFen,
      note: `采购核算 ${weekStart}`,
      categoryId: null,
    })
  })
}
seedDemoExpenses()

// ---------- 家庭设置 mock（S9）----------

// 家庭设置：成员数 / 周预算（分）/ 忌口食材 / 常备调料
// 默认常备调料沿用 S7 的 DEFAULT_PANTRY、忌口为空，保证"不改设置时采购清单结果与 S7 完全一致"
const family = {
  id: 1,
  name: '我的家庭',
  memberCount: 3,
  weekBudgetFen: 40000, // 周预算（分）：默认 ¥400
  preferences: [], // 忌口食材名称/别名（如「虾」，聚合时按别名归一）
  defaultPantry: [...DEFAULT_PANTRY], // 常备调料名称/别名（默认过滤，不写进采购清单）
}

/**
 * 把字符串数组去重并去掉空白项：设置页提交的忌口/常备调料都是名称数组
 * @param {unknown} value 任意值
 * @returns {string[]|null} 非法输入返回 null（表示本次不改该字段）
 */
function normalizeNameList(value) {
  if (!Array.isArray(value)) return null
  const names = value.map((item) => String(item).trim()).filter(Boolean)
  return [...new Set(names)]
}

// 查询家庭设置：工作台预算卡、统计预算线、采购聚合都读它
function getFamilyHandler() {
  return family
}

// 保存家庭设置：只更新传入的字段；数值做范围校验，名称数组去重
function updateFamilyHandler(config) {
  const body = parseBody(config)

  if (body.memberCount !== undefined) {
    const memberCount = Math.round(Number(body.memberCount))
    if (!(memberCount >= 1 && memberCount <= 10)) businessError(400, '家庭成员数需为 1-10')
    family.memberCount = memberCount
  }

  if (body.weekBudgetFen !== undefined) {
    const weekBudgetFen = Math.round(Number(body.weekBudgetFen))
    if (!Number.isFinite(weekBudgetFen) || weekBudgetFen < 0) businessError(400, '周预算不能为负数')
    family.weekBudgetFen = weekBudgetFen
  }

  const preferences = normalizeNameList(body.preferences)
  if (preferences) family.preferences = preferences

  const defaultPantry = normalizeNameList(body.defaultPantry)
  if (defaultPantry) family.defaultPantry = defaultPantry

  return family
}

const UNMERGEABLE_GROUP_NAME = '不可换算（按需购买）'

// 种子库存：R6 起冰箱只做「家里有什么」的记录，不再参与采购抵扣；
// R6 整改后不管理调味类，种子覆盖 7 个非调味品类（水果/蔬菜/肉禽/蛋奶/水产/主食/其他），
// 其中几项保持临期（≤3 天）用于验收「按临期」视图。
function seedPantry() {
  const today = formatDate(new Date())
  const seed = [
    { name: '番茄', amount: 600, unit: 'g', expireInDays: 5 },
    { name: '土豆', amount: 800, unit: 'g', expireInDays: 20 },
    { name: '鸡蛋', amount: 6, unit: '个', expireInDays: 25 },
    { name: '黄瓜', amount: 300, unit: 'g', expireInDays: 2 },
    { name: '青椒', amount: 200, unit: 'g', expireInDays: 6 },
    { name: '洋葱', amount: 300, unit: 'g', expireInDays: 15 },
    { name: '猪五花', amount: 500, unit: 'g', expireInDays: 3 },
    { name: '里脊肉', amount: 400, unit: 'g', expireInDays: 2 },
    { name: '鲈鱼', amount: 500, unit: 'g', expireInDays: 2 },
    { name: '大米', amount: 2000, unit: 'g', expireInDays: 150 },
    { name: '豆腐', amount: 2, unit: '个', expireInDays: 2 },
    { name: '苹果', amount: 3, unit: '个', expireInDays: 5 },
    { name: '橙子', amount: 4, unit: '个', expireInDays: 4 },
  ]
  seed.forEach((row) => {
    const ingredient = ingredientByName.get(row.name)
    if (!ingredient) return
    // 购买日设为昨天（避免"今天刚买"的不真实感），到期日 = 今天 + 指定天数
    pantryItems.push({
      id: pantrySeedId++,
      familyId: 1,
      // R6：库存行同时存 ingredientId / name / categoryId，自由名称条目没有 ingredientId
      ingredientId: ingredient.id,
      name: ingredient.name,
      categoryId: ingredient.categoryId,
      amount: row.amount,
      unit: row.unit,
      boughtAt: addDays(today, -1),
      expireAt: addDays(today, row.expireInDays ?? ingredient.shelfLifeDays ?? 7),
    })
  })
}
seedPantry()

/**
 * 把库存行 join 上食材名称 / 品类 / 保质期，并算出"剩余天数"（负数表示已过期）
 * R6：库存行自带 name / categoryId（支持字典外的自由名称）；
 *     只有 ingredientId 的老数据再从食材字典补名称与品类
 */
function toPantryRow(item) {
  const ingredient = item.ingredientId ? ingredientById.get(Number(item.ingredientId)) : null
  // 品类优先用库存行自己存的（自由名称保存时已归类），兜底「其他」
  const categoryId = item.categoryId ?? ingredient?.categoryId ?? FOOD_CATEGORY_ID.other
  const category = categories.find((row) => row.id === categoryId)
  const today = formatDate(new Date())
  // 名称优先用库存行自己存的：自由名称不能被字典结果覆盖成「未知食材」
  const name = item.name || ingredient?.name || '未知食材'
  return {
    id: item.id,
    familyId: item.familyId,
    ingredientId: item.ingredientId ?? null,
    name,
    categoryId,
    categoryName: category?.name || '其他',
    unitBase: ingredient?.unitBase || item.unit,
    shelfLifeDays: ingredient?.shelfLifeDays ?? 0,
    amount: item.amount,
    unit: item.unit,
    display: toDisplay(item.amount, item.unit),
    boughtAt: item.boughtAt,
    expireAt: item.expireAt,
    // 剩余天数：到期日 - 今天（都是 00:00 的本地日期，除以一天毫秒数）
    daysLeft: Math.round((parseDate(item.expireAt) - parseDate(today)) / 86400000),
  }
}

/**
 * 校验并整理库存表单（新增 / 编辑共用，R6 起支持字典外的自由名称）
 * 规则：
 * - 名称必填（≤20 字）：先按食材字典/别名精确匹配品类；匹配不到再用关键词规则兜底；都认不出归「其他」
 * - 数量 > 0 的整数；单位只允许 g / ml / 个（与手动添加下拉一致）
 * - 购买日期缺省今天；到期日期缺省「购买日期 + 食材保质期（字典外默认 7 天）」
 * @param {object} body 请求体
 * @param {object} [currentItem] 编辑时的原记录（新增时为空）
 * @returns {{ ingredientId:number|null, name:string, categoryId:number, amount:number, unit:string, boughtAt:string, expireAt:string }}
 */
function normalizePantryPayload(body, currentItem) {
  // 名称必填：库存卡片按名称展示，空名称没有记录意义
  const name = String(body.name ?? currentItem?.name ?? '').trim()
  if (!name) businessError(400, '请输入食材名称')
  if (name.length > 20) businessError(400, '食材名称不能超过 20 个字')

  // 字典/别名精确匹配：命中就沿用字典品类，并记下 ingredientId（供「现有食材可做」筛选）
  const ingredient = findIngredient({ name })
  // 字典匹配不到时用关键词兜底；仍识别不了会返回「其他」，保证库存能落卡
  const categoryId = ingredient?.categoryId ?? classifyFoodName(name)
  // R6 整改：调味类不纳入冰箱管理（油/盐/葱姜蒜等常备调料在家庭设置里维护），直接拒绝保存
  if (categoryId === FOOD_CATEGORY_ID.condiment) {
    businessError(400, '调味类食材不纳入冰箱管理')
  }

  // 数量必须是正整数，避免出现 0 或小数库存
  const rawAmount = body.amount === undefined ? currentItem?.amount : body.amount
  const amount = Math.round(Number(rawAmount) || 0)
  if (amount <= 0) businessError(400, '数量必须大于 0')

  // 单位只支持手动添加下拉里的 g / ml / 个（库存不再参与采购换算，不做单位归一）
  const unit = String(body.unit ?? currentItem?.unit ?? 'g')
  if (!['g', 'ml', '个'].includes(unit)) businessError(400, '单位仅支持 g / ml / 个')

  const boughtAt = String(body.boughtAt ?? currentItem?.boughtAt ?? formatDate(new Date()))
  // 到期日缺省：优先用字典保质期，字典外自由名称默认 7 天
  const expireAt = String(
    body.expireAt ?? currentItem?.expireAt ?? addDays(boughtAt, ingredient?.shelfLifeDays || 7),
  )
  return {
    ingredientId: ingredient?.id ?? null,
    name,
    categoryId,
    amount,
    unit,
    boughtAt,
    expireAt,
  }
}

/**
 * 库存查询：
 * - 不传 page → 返回数组（R6 冰箱页分类/临期面板一次取全量）
 * - 传 page → 返回分页对象（保留给管理端/后续翻页场景）
 * 支持 keyword（食材名）与 categoryId 过滤；按到期日升序（临期/过期优先展示）。
 */
function getPantryHandler(config) {
  const params = config.params || {}
  const keyword = String(params.keyword || '').trim()
  const categoryId =
    params.categoryId === undefined || params.categoryId === '' ? null : Number(params.categoryId)

  // 调味类不纳入冰箱：即便有历史数据也不返回，避免油/盐混进冰箱列表
  let rows = pantryItems
    .map(toPantryRow)
    .filter((row) => row.categoryId !== FOOD_CATEGORY_ID.condiment)
  if (keyword) rows = rows.filter((row) => row.name.includes(keyword))
  if (categoryId !== null) rows = rows.filter((row) => row.categoryId === categoryId)

  // 到期日升序：快过期的排在前面，库存页一眼能看到要优先吃的食材
  rows.sort((a, b) => a.expireAt.localeCompare(b.expireAt) || a.id - b.id)

  if (params.page !== undefined && params.page !== '') return paginateList(rows, params)
  return rows
}

// 新增库存：同一食材不同批次分行记录（各自有购买日/到期日）；R6 支持字典外自由名称
function createPantryHandler(config) {
  const payload = normalizePantryPayload(parseBody(config))
  const item = { id: pantrySeedId++, familyId: 1, ...payload }
  pantryItems.push(item)
  return toPantryRow(item)
}

// 编辑库存：名称 / 数量 / 单位 / 购买日 / 到期日都可改；名称变化会重新归类
function updatePantryHandler(config, routeParams) {
  const item = pantryItems.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '库存记录不存在')
  Object.assign(item, normalizePantryPayload(parseBody(config), item))
  return toPantryRow(item)
}

// 删除库存
function deletePantryHandler(config, routeParams) {
  const index = pantryItems.findIndex((row) => row.id === Number(routeParams.id))
  if (index < 0) httpError(404, '库存记录不存在')
  const [removed] = pantryItems.splice(index, 1)
  return { id: removed.id }
}

// 组装聚合引擎的输入：mock 端从"后端数据"直接构建（前端则通过接口拼装，两边都喂给同一个纯函数）
// R1：计划里可能有导入菜谱 → 先确保它们的详情已加载，再放进 recipeMap
async function buildShoppingInput(weekStart) {
  const plan = plans.find((item) => item.weekStart === weekStart)
  const weekItems = plan
    ? planItems
        .filter((item) => item.planId === plan.id)
        .map((item) => ({
          recipeId: item.recipeId,
          servings: item.servings,
          date: item.date,
          mealType: item.mealType,
        }))
    : []

  // 导入菜谱详情按需加载（本地菜谱不触发）
  await ensurePlanningRecipes(weekItems.map((item) => item.recipeId))

  // 聚合只关心"配方行 + 基础份数"，这里把本地菜谱和计划中用到的导入菜谱都放进 map
  const recipeMap = {}
  const addRecipeToMap = (recipe) => {
    if (!recipe) return
    recipeMap[recipe.id] = {
      // R5：聚合需要菜谱标题，按需购买组展示"食材来自哪些菜"
      title: recipe.title,
      baseServings: recipe.baseServings,
      ingredients: recipe.ingredients.map((row) => ({
        ingredientId: row.ingredientId,
        name: row.name,
        standardName: row.standardName,
        amount: row.amount,
        unit: row.unit,
      })),
    }
  }
  recipes.forEach(addRecipeToMap)
  weekItems.forEach((item) => {
    if (!recipeMap[item.recipeId]) addRecipeToMap(findPlanningRecipeSync(item.recipeId))
  })

  const ingredientMap = {}
  ingredients.forEach((ingredient) => {
    ingredientMap[ingredient.id] = {
      id: ingredient.id,
      name: ingredient.name,
      aliases: ingredient.aliases,
      unitBase: ingredient.unitBase,
      pricePerUnit: ingredient.pricePerUnit,
      categoryId: ingredient.categoryId,
    }
  })

  return {
    weekItems,
    recipeMap,
    ingredientMap,
    categories: categories
      .filter((item) => item.type === 'ingredient')
      .map((item) => ({ id: item.id, name: item.name })),
    // 常备调料 / 忌口来自家庭设置（S9）：设置默认值等于 S7 的 DEFAULT_PANTRY + 空忌口
    defaultPantry: family.defaultPantry,
    preferences: family.preferences,
  }
}

// ===== 8 步聚合：mock 的 generate 内部同样调用聚合纯函数，返回"后端结果"供前端对照 =====
async function buildShoppingAggregation(weekStart) {
  return aggregateShoppingList(await buildShoppingInput(weekStart))
}

/** 生成计划指纹：用于判断采购清单是否需要随计划变化自动重新生成 */
function buildPlanSignature(weekItems) {
  return weekItems
    .map((item) => `${item.date}|${item.mealType}|${item.recipeId}|${item.servings}`)
    .sort()
    .join(';')
}

/** 把聚合结果加上清单项 id，变成可存储、可编辑的采购清单 */
async function createShoppingList(weekStart) {
  // R5：自动生成需要「计划指纹」判断计划是否变化（变化才重新生成，避免覆盖用户手动改过的分量）
  const input = await buildShoppingInput(weekStart)
  const aggregation = aggregateShoppingList(input)
  return {
    id: shoppingSeedId++,
    familyId: 1,
    weekStart,
    status: 'draft',
    // 计划指纹：日期/餐次/菜谱/份数排序后拼接，前端用同一算法判断是否需要自动刷新清单
    planSignature: buildPlanSignature(input.weekItems),
    createdAt: formatDate(new Date()),
    groups: aggregation.groups.map((group) => ({
      ...group,
      items: group.items.map((item) => ({
        ...item,
        id: shoppingItemSeedId++,
        source: 'plan',
        note: '',
      })),
    })),
    unmergeableGroup: {
      ...aggregation.unmergeableGroup,
      items: aggregation.unmergeableGroup.items.map((item) => ({
        ...item,
        id: shoppingItemSeedId++,
        source: 'plan',
        note: '',
      })),
    },
    summary: { ...aggregation.summary },
  }
}

// 重新汇总采购清单数字（改分量 / 手动添加 / 删除后调用）
function recalcShoppingSummary(list) {
  let itemCount = 0
  let estAmountFen = 0
  list.groups.forEach((group) => {
    group.items.forEach((item) => {
      itemCount += 1
      estAmountFen += item.priceFen
    })
  })
  list.unmergeableGroup.items.forEach((item) => {
    itemCount += 1
    estAmountFen += item.priceFen
  })
  list.summary = {
    itemCount,
    groupCount: list.groups.length,
    recipeCount: list.summary?.recipeCount || 0,
    estAmountFen,
  }
}

/** 按 id 找清单 + 清单项（改分量 / 删除用） */
function findShoppingItem(itemId) {
  const targetId = Number(itemId)
  for (const list of shoppingLists) {
    for (const group of list.groups) {
      const item = group.items.find((row) => row.id === targetId)
      if (item) return { list, group, item }
    }
    const unmergeableItem = list.unmergeableGroup.items.find((row) => row.id === targetId)
    if (unmergeableItem) return { list, group: list.unmergeableGroup, item: unmergeableItem }
  }
  return null
}

/** 计算一条采购项金额（分）：与聚合引擎的计价规则一致 */
function calcItemPriceFen(ingredient, amount, unit) {
  const price = Number(ingredient.pricePerUnit) || 0
  if (unit === 'g' || unit === 'ml') return Math.round((price * amount) / 1000)
  return Math.round(price * amount)
}

/** 采购清单必须是草稿状态才允许修改（确认后锁定） */
function ensureDraftShoppingList(list) {
  if (!list) httpError(404, '采购清单不存在')
  if (list.status !== 'draft') businessError(400, '采购清单已确认，不能继续修改')
  return list
}

// 查询某周采购清单：未生成返回 null
function getShoppingHandler(config) {
  const weekStart = String(config.params?.weekStart || getWeekStart(new Date()))
  return shoppingLists.find((item) => item.weekStart === weekStart) || null
}

// 生成/重新生成某周采购清单（已确认的清单不允许重新生成）
async function generateShoppingHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || getWeekStart(new Date()))
  const plan = plans.find((item) => item.weekStart === weekStart)
  const weeklyItemCount = plan ? planItems.filter((row) => row.planId === plan.id).length : 0
  if (weeklyItemCount === 0) businessError(400, '本周还没有排餐，请先去一周计划页排菜')

  const existing = shoppingLists.find((item) => item.weekStart === weekStart)
  if (existing?.status === 'confirmed') {
    businessError(400, '采购清单已确认，不能重新生成')
  }

  const list = await createShoppingList(weekStart)
  if (existing) shoppingLists.splice(shoppingLists.indexOf(existing), 1, list)
  else shoppingLists.push(list)
  return list
}

// 修改采购项分量：建议量只是初始值，用户填多少就存多少（金额按食材均价重算）
function patchShoppingItemHandler(config, routeParams) {
  const found = findShoppingItem(routeParams.id)
  if (!found) httpError(404, '采购项不存在')
  ensureDraftShoppingList(found.list)

  const body = parseBody(config)
  const amount = Math.round(Number(body.amount) || 0)
  if (amount <= 0) businessError(400, '分量必须大于 0')

  const item = found.item
  item.amount = amount
  item.display = toDisplay(amount, item.unit)
  // 不可换算项无法按均价计价，金额保持 0；可换算项按整数最小单位重算金额（分）
  if (found.list.groups.includes(found.group)) {
    const ingredient = ingredients.find((row) => row.id === item.ingredientId)
    item.priceFen = ingredient ? calcItemPriceFen(ingredient, amount, item.unit) : 0
  } else {
    item.priceFen = 0
  }
  recalcShoppingSummary(found.list)
  return item
}

// 删除采购项（草稿状态才可删）
function deleteShoppingItemHandler(config, routeParams) {
  const found = findShoppingItem(routeParams.id)
  if (!found) httpError(404, '采购项不存在')
  ensureDraftShoppingList(found.list)

  const items = found.group.items
  const index = items.findIndex((row) => row.id === found.item.id)
  if (index >= 0) items.splice(index, 1)
  recalcShoppingSummary(found.list)
  return { id: found.item.id, summary: found.list.summary }
}

// 手动添加采购项：清单不存在时先建空草稿；已确认时拒绝
function addShoppingItemHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || getWeekStart(new Date()))
  const ingredient = ingredients.find((item) => item.id === Number(body.ingredientId))
  if (!ingredient) httpError(404, '食材不存在')

  const amount = Math.round(Number(body.amount) || 0)
  if (amount <= 0) businessError(400, '分量必须大于 0')
  const unit = body.unit || ingredient.unitBase
  if (!canMerge(unit, ingredient.unitBase)) businessError(400, '单位与食材基准单位不可换算')
  const normalized = normalize(amount, unit)

  let list = shoppingLists.find((item) => item.weekStart === weekStart)
  if (!list) {
    list = {
      id: shoppingSeedId++,
      familyId: 1,
      weekStart,
      status: 'draft',
      createdAt: formatDate(new Date()),
      groups: [],
      unmergeableGroup: { categoryName: UNMERGEABLE_GROUP_NAME, items: [] },
      summary: { itemCount: 0, groupCount: 0, recipeCount: 0, estAmountFen: 0 },
    }
    shoppingLists.push(list)
  }
  ensureDraftShoppingList(list)

  // 按品类找分组，没有就新建
  let group = list.groups.find((item) => Number(item.categoryId) === Number(ingredient.categoryId))
  if (!group) {
    group = {
      categoryId: ingredient.categoryId,
      categoryName: categories.find((item) => item.id === ingredient.categoryId)?.name || '其他',
      items: [],
    }
    list.groups.push(group)
    list.groups.sort((a, b) => Number(a.categoryId) - Number(b.categoryId))
  }

  // 同食材 + 同单位已存在 → 分量与金额合并
  const priceFen = calcItemPriceFen(ingredient, normalized.amount, normalized.unit)
  const existing = group.items.find(
    (item) => item.ingredientId === ingredient.id && item.unit === normalized.unit,
  )
  if (existing) {
    existing.amount += normalized.amount
    existing.display = toDisplay(existing.amount, existing.unit)
    existing.priceFen += priceFen
    existing.source = 'manual'
  } else {
    group.items.push({
      id: shoppingItemSeedId++,
      key: `${ingredient.id}__${normalized.unit}`,
      ingredientId: ingredient.id,
      name: ingredient.name,
      amount: normalized.amount,
      unit: normalized.unit,
      display: toDisplay(normalized.amount, normalized.unit),
      priceFen,
      source: 'manual',
      note: String(body.note || ''),
    })
    group.items.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
  }

  recalcShoppingSummary(list)
  return list
}

// 确认采购清单：状态置 confirmed 并锁定
function confirmShoppingHandler(config, routeParams) {
  const list = shoppingLists.find((item) => item.id === Number(routeParams.id))
  if (!list) httpError(404, '采购清单不存在')
  if (list.status !== 'draft') businessError(400, '该采购清单已确认')
  if (!list.summary.itemCount) businessError(400, '采购清单为空，不能确认')
  list.status = 'confirmed'
  list.confirmedAt = formatDate(new Date())
  return list
}

// ---------- 核算清单 ----------

/** 按周找核算清单 */
function findShoppingAccount(weekStart) {
  return shoppingAccounts.find((item) => item.weekStart === weekStart) || null
}

/** 重新汇总核算清单：实付合计 = 所有核算项金额（分）之和 */
function recalcAccountSummary(account) {
  const actualAmountFen = account.items.reduce((sum, item) => sum + item.priceFen, 0)
  account.summary = { itemCount: account.items.length, actualAmountFen }
}

/** 核算清单必须是草稿状态才允许修改（确认后锁定） */
function ensureDraftAccount(account) {
  if (!account) httpError(404, '核算清单不存在')
  if (account.status !== 'draft') businessError(400, '核算已确认，不能继续修改')
  return account
}

// 查询某周核算清单：未生成返回 null
function getShoppingAccountHandler(config) {
  const weekStart = String(config.params?.weekStart || getWeekStart(new Date()))
  return findShoppingAccount(weekStart)
}

// 从已确认的采购清单生成核算清单草稿：默认带出食材、分量、预估金额（用户可改）
function createShoppingAccountHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || getWeekStart(new Date()))

  const shoppingList = shoppingLists.find((item) => item.weekStart === weekStart)
  if (!shoppingList) businessError(400, '请先生成采购清单')
  if (shoppingList.status !== 'confirmed') businessError(400, '请先确认采购清单，再开始核算')

  // 已生成过核算清单则直接返回（避免重复创建）
  const existing = findShoppingAccount(weekStart)
  if (existing) return existing

  const items = []
  shoppingList.groups.forEach((group) => {
    group.items.forEach((item) => {
      items.push({
        id: shoppingAccountItemSeedId++,
        ingredientId: item.ingredientId,
        name: item.name,
        // 调味类按需购买：核算时金额可改，但不强制记录分量
        amount: item.isUnknownAmount ? 0 : item.amount,
        unit: item.unit,
        display: item.isUnknownAmount ? '按需购买' : toDisplay(item.amount, item.unit),
        priceFen: item.priceFen,
        source: 'list',
        note: item.note || (item.isUnknownAmount ? '按需购买' : ''),
        // 来源菜谱：核算清单与采购清单保持同一来源备注
        sources: item.sources || [],
      })
    })
  })
  shoppingList.unmergeableGroup.items.forEach((item) => {
    items.push({
      id: shoppingAccountItemSeedId++,
      ingredientId: item.ingredientId,
      name: item.name,
      amount: item.isUnknownAmount ? 0 : item.amount,
      unit: item.unit,
      display: item.isUnknownAmount ? '按需购买' : toDisplay(item.amount, item.unit),
      priceFen: 0,
      source: 'list',
      note: item.isUnknownAmount ? '按需购买' : item.note || '按需购买',
      sources: item.sources || [],
    })
  })

  const account = {
    id: shoppingAccountSeedId++,
    familyId: 1,
    weekStart,
    shoppingListId: shoppingList.id,
    status: 'draft',
    items,
    summary: { itemCount: 0, actualAmountFen: 0 },
    createdAt: formatDate(new Date()),
  }
  recalcAccountSummary(account)
  shoppingAccounts.push(account)
  return account
}

// 修改核算项：分量 / 金额都可自由改（金额单位：分）
function patchShoppingAccountItemHandler(config, routeParams) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || '')
  const account = weekStart
    ? findShoppingAccount(weekStart)
    : shoppingAccounts.find((item) => item.items.some((row) => row.id === Number(routeParams.id)))
  ensureDraftAccount(account)

  const item = account.items.find((row) => row.id === Number(routeParams.id))
  if (!item) httpError(404, '核算项不存在')

  if (body.amount !== undefined) {
    const amount = Math.round(Number(body.amount) || 0)
    if (amount <= 0) businessError(400, '分量必须大于 0')
    item.amount = amount
    item.display = toDisplay(amount, item.unit)
  }
  if (body.priceFen !== undefined) {
    const priceFen = Math.round(Number(body.priceFen) || 0)
    if (priceFen < 0) businessError(400, '金额不能为负数')
    item.priceFen = priceFen
  }
  recalcAccountSummary(account)
  return item
}

// 手动添加核算项（采购时临时多买的东西）
function addShoppingAccountItemHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || getWeekStart(new Date()))
  const account = findShoppingAccount(weekStart)
  ensureDraftAccount(account)

  const ingredient = ingredients.find((item) => item.id === Number(body.ingredientId))
  if (!ingredient) httpError(404, '食材不存在')
  const amount = Math.round(Number(body.amount) || 0)
  if (amount <= 0) businessError(400, '分量必须大于 0')
  const unit = body.unit || ingredient.unitBase
  if (!canMerge(unit, ingredient.unitBase)) businessError(400, '单位与食材基准单位不可换算')
  const normalized = normalize(amount, unit)
  // 金额不传则按食材均价估一个默认值，用户可在行内修改
  const priceFen =
    body.priceFen !== undefined
      ? Math.max(0, Math.round(Number(body.priceFen) || 0))
      : calcItemPriceFen(ingredient, normalized.amount, normalized.unit)

  // 同食材 + 同单位合并分量与金额
  const existing = account.items.find(
    (item) => item.ingredientId === ingredient.id && item.unit === normalized.unit,
  )
  if (existing) {
    existing.amount += normalized.amount
    existing.display = toDisplay(existing.amount, existing.unit)
    existing.priceFen += priceFen
    existing.source = 'manual'
  } else {
    account.items.push({
      id: shoppingAccountItemSeedId++,
      ingredientId: ingredient.id,
      name: ingredient.name,
      amount: normalized.amount,
      unit: normalized.unit,
      display: toDisplay(normalized.amount, normalized.unit),
      priceFen,
      source: 'manual',
      note: String(body.note || ''),
    })
  }
  recalcAccountSummary(account)
  return account
}

// 删除核算项
function deleteShoppingAccountItemHandler(config, routeParams) {
  const account = shoppingAccounts.find((item) =>
    item.items.some((row) => row.id === Number(routeParams.id)),
  )
  ensureDraftAccount(account)
  const index = account.items.findIndex((row) => row.id === Number(routeParams.id))
  account.items.splice(index, 1)
  recalcAccountSummary(account)
  return account
}

// 确认核算：锁定 + 按实付金额写一条支出记录
function confirmShoppingAccountHandler(config, routeParams) {
  const account = shoppingAccounts.find((item) => item.id === Number(routeParams.id))
  ensureDraftAccount(account)
  account.status = 'done'
  account.confirmedAt = formatDate(new Date())
  recalcAccountSummary(account)
  expenses.push({
    id: expenseSeedId++,
    familyId: 1,
    date: account.confirmedAt,
    amountFen: account.summary.actualAmountFen,
    note: `采购核算 ${account.weekStart}`,
    categoryId: null,
  })
  return account
}

// 支出列表（S8 统计会用到；验收"确认核算写入支出"）
function getExpensesHandler() {
  return expenses
}

// ---------- 统计接口 mock（S8）----------
// 数据来源：expenses（S7 确认核算写入）+ plans/planItems（一周计划）+ recipes（菜谱营养）；
// 所有 handler 只读内存数据，不改任何业务状态。

// 营养摄入 handler 用的指标 key（推荐值 NUTRITION_RECOMMEND 从 utils/constants 导入，与智能配菜共用）
const NUTRITION_KEYS = ['protein', 'fat', 'carb', 'fiber', 'sodium']

/**
 * 把 weeks 参数夹到 1–8 周：URL 参数都是字符串，非法值回退到默认 4 周（统计页默认"近 4 周"）
 * @param {unknown} value 查询参数
 * @returns {number} 合法周数
 */
function normalizeWeeks(value) {
  const weeks = Math.round(Number(value) || 4)
  return Math.max(1, Math.min(8, weeks))
}

/**
 * 生成「截止本周」的连续 weekStart 列表：近 4 周 → [3 周前的周一, …, 本周周一]
 * @param {number} weeks 周数
 * @returns {string[]} 周一日期列表（升序）
 */
function getRecentWeekStarts(weeks) {
  const currentWeekStart = getWeekStart(new Date())
  return Array.from({ length: weeks }, (_, index) =>
    addDays(currentWeekStart, (index - (weeks - 1)) * 7),
  )
}

/**
 * 判断日期是否落在某一周（周一 ~ 周日）；日期都是 YYYY-MM-DD 字符串，可以直接比较大小
 * @param {string} date 日期
 * @param {string} weekStart 周一日期
 * @returns {boolean}
 */
function isDateInWeek(date, weekStart) {
  return date >= weekStart && date <= addDays(weekStart, 6)
}

// 支出趋势：按周汇总 expenses（金额单位：分）；budget 取家庭设置周预算（S9 接入）
function getExpenseTrendHandler(config) {
  const weeks = normalizeWeeks(config.params?.weeks ?? 8)
  return getRecentWeekStarts(weeks).map((weekStart) => {
    // 该周内的支出合计（核算日期落在本周）
    const actual = expenses
      .filter((row) => isDateInWeek(row.date, weekStart))
      .reduce((sum, row) => sum + row.amountFen, 0)
    // 预算按"当前家庭周预算"平铺展示（历史周没有单独快照，演示场景够用）
    return { weekStart, budget: family.weekBudgetFen, actual }
  })
}

// 营养摄入：统计范围内「已排餐日」的日均营养 vs 成年人日均推荐值
function getNutritionHandler(config) {
  const weeks = normalizeWeeks(config.params?.weeks)
  const weekStarts = getRecentWeekStarts(weeks)
  // 范围内的计划项：先按 weekStart 找到计划 id，再筛出计划项
  const planIds = plans.filter((plan) => weekStarts.includes(plan.weekStart)).map((plan) => plan.id)
  const items = planItems.filter((item) => planIds.includes(item.planId))
  // 范围内没有排餐：返回 null，页面显示空态（不画空雷达图）
  if (items.length === 0) return null

  const totals = { protein: 0, fat: 0, carb: 0, fiber: 0, sodium: 0 }
  // 只统计"排过餐的日期"：范围内可能只有 1 周有数据，用范围总天数做分母会把均值拉得很低
  const mealDates = new Set()
  items.forEach((item) => {
    // R1：导入菜谱也要计入"已排餐日期"（营养为 0，R7 统计页会标注覆盖率）
    const summary = findRecipeSummary(item.recipeId)
    if (!summary) return
    mealDates.add(item.date)
    const localRecipe = recipes.find((row) => row.id === item.recipeId)
    if (!localRecipe) return
    // 菜谱营养字段按「每份」存，× 份数才是一餐的总摄入
    NUTRITION_KEYS.forEach((key) => {
      totals[key] += (Number(localRecipe[key]) || 0) * (Number(item.servings) || 0)
    })
  })

  const dayCount = mealDates.size || 1
  const nutrition = {}
  NUTRITION_KEYS.forEach((key) => {
    nutrition[key] = {
      // 日均保留 1 位小数（g / mg 都不需要更高精度）
      actual: Math.round((totals[key] / dayCount) * 10) / 10,
      recommend: NUTRITION_RECOMMEND[key],
    }
  })
  return nutrition
}

// 品类占比：食材品类维度的金额（单位：分）
// 口径：优先用范围内已确认核算的实际金额；没有核算数据时回退为计划聚合的预估金额
async function getCategoryShareHandler(config) {
  const weeks = normalizeWeeks(config.params?.weeks)
  const weekStarts = getRecentWeekStarts(weeks)
  const categoryAmount = new Map()

  // 1) 优先取范围内已确认核算的清单项（实际金额，最准确）
  const doneAccounts = shoppingAccounts.filter(
    (account) => account.status === 'done' && weekStarts.includes(account.weekStart),
  )
  doneAccounts.forEach((account) => {
    account.items.forEach((item) => {
      const ingredient = ingredients.find((row) => row.id === item.ingredientId)
      const category = categories.find((row) => row.id === ingredient?.categoryId)
      if (!category) return
      categoryAmount.set(
        category.name,
        (categoryAmount.get(category.name) || 0) + (Number(item.priceFen) || 0),
      )
    })
  })

  // 2) 回退：按计划预估金额（复用 S7 的 8 步聚合纯函数，不重复实现计价逻辑）
  if (doneAccounts.length === 0) {
    for (const weekStart of weekStarts) {
      const aggregation = await buildShoppingAggregation(weekStart)
      aggregation.groups.forEach((group) => {
        const amount = group.items.reduce((sum, item) => sum + item.priceFen, 0)
        if (amount > 0)
          categoryAmount.set(
            group.categoryName,
            (categoryAmount.get(group.categoryName) || 0) + amount,
          )
      })
    }
  }

  return [...categoryAmount.entries()]
    .map(([categoryName, amount]) => ({ categoryName, amount }))
    .sort((a, b) => b.amount - a.amount)
}

// 菜谱分布：上架菜谱按烹饪方式统计数量（全库口径，不随时间范围变化）
// R1：数据源含导入菜谱 → 分布图能体现 1019 道全库的构成（本地 + HowToCook/cook）
function getRecipeDistributionHandler() {
  const counter = new Map()
  getAllRecipeSummaries()
    .filter((recipe) => recipe.status === 1)
    .forEach((recipe) => counter.set(recipe.method, (counter.get(recipe.method) || 0) + 1))
  return [...counter.entries()]
    .map(([method, count]) => ({ method, count }))
    .sort((a, b) => b.count - a.count)
}

// ---------- 智能配菜推荐 mock（S10）----------

// 组装推荐输入：全部菜谱（本地 + 导入摘要）+ 库存 + 家庭设置 + 本周计划
// R1 说明：导入菜谱不加载详情（1019 条太重），用摘要里的主料名映射成 ingredientId，
// 营养字段为 0、成本标记为 null（recommend.js 对未知成本给中性分），保证推荐仍可用。
function recommendHandler(config) {
  const body = parseBody(config)
  const weekStart = String(body.weekStart || getWeekStart(new Date()))
  const plan = plans.find((item) => item.weekStart === weekStart)
  const planItemRows = plan ? planItems.filter((item) => item.planId === plan.id) : []

  // 本地 40 道：完整数据（营养/成本都可算）
  const localRecipes = recipes.map((recipe) => ({
    ...recipe,
    categoryName: categories.find((category) => category.id === recipe.categoryId)?.name || '',
    costPerServingFen: calcRecipeCostFenByServing(recipe),
  }))

  // 导入菜谱：只用摘要 + 主料名映射出的 ingredientId（不加载 2.6MB 详情）
  const importedRecipes = getAllImportedSummaries().map((summary) => ({
    ...summary,
    ingredients: (summary.mainIngredients || [])
      .map((name) => {
        const ingredient = ingredientByName.get(normalizeIngredientName(name))
        return ingredient
          ? { ingredientId: ingredient.id, name: ingredient.name, amount: null, unit: '' }
          : null
      })
      .filter(Boolean),
    costPerServingFen: null,
    protein: 0,
    fat: 0,
    carb: 0,
    fiber: 0,
    sodium: 0,
  }))

  const recipeList = [...localRecipes, ...importedRecipes]

  const ingredientMap = {}
  ingredients.forEach((ingredient) => {
    ingredientMap[ingredient.id] = {
      id: ingredient.id,
      name: ingredient.name,
      aliases: ingredient.aliases,
      unitBase: ingredient.unitBase,
      pricePerUnit: ingredient.pricePerUnit,
      categoryId: ingredient.categoryId,
    }
  })

  return recommendRecipes({
    recipes: recipeList,
    ingredientMap,
    // 库存：推荐只判断「有没有库存」（数量 > 0 即命中），单位不影响命中判断
    // R6：字典外的自由名称条目没有 ingredientId，无法与推荐算法的主料 id 对上，不参与库存判断
    pantryStock: pantryItems
      .filter((row) => row.ingredientId)
      .map((row) => ({
        ingredientId: row.ingredientId,
        amount: row.amount,
        unit: row.unit,
      })),
    preferences: family.preferences,
    // 预算：优先用本周计划单独设置的预算，未设置时继承家庭周预算（R4）
    family: {
      weekBudgetFen: plan?.budgetFen ?? family.weekBudgetFen,
      memberCount: family.memberCount,
    },
    // 计划项带 date：营养缺口按「已排餐日期的日均」计算，与统计页口径一致
    planItems: planItemRows.map((item) => ({
      recipeId: item.recipeId,
      servings: item.servings,
      date: item.date,
    })),
    today: formatDate(new Date()),
    topN: Number(body.topN) || 7,
  })
}

// ---------- 认证接口 handler（S2）----------

// 登录：校验用户名/密码/账号状态，成功后返回 token + 用户信息
function loginHandler(config) {
  const { username = '', password = '' } = parseBody(config)
  const user = users.find((item) => item.username === username)

  // 用户名或密码错误：业务错误（HTTP 200 + code 400），让拦截器统一弹出 message
  if (!user || user.password !== password) businessError(400, '用户名或密码错误')
  // 账号被禁用：业务错误 403
  if (user.status !== 1) businessError(403, '账号已被禁用，请联系管理员')

  // token 里带用户名：刷新页面后 mock 仍能根据 token 找回用户（不需要服务端 session）
  return {
    token: `${MOCK_TOKEN_PREFIX}${user.username}`,
    userInfo: toUserInfo(user),
  }
}

// 获取当前用户：校验 Authorization 里的 token，无效返回 401（交给拦截器做登录过期处理）
function getMeHandler(config) {
  const token = getBearerToken(config)
  const user = token.startsWith(MOCK_TOKEN_PREFIX)
    ? users.find((item) => item.username === token.slice(MOCK_TOKEN_PREFIX.length))
    : null

  if (!user || user.status !== 1) httpError(401, '登录已过期，请重新登录')
  return toUserInfo(user)
}

// 路由表：method + 路径匹配；带 :id 的动态段由 findRoute 用正则匹配，其余接口随阶段补充
const routes = [
  { method: 'get', path: '/recipes', handler: getRecipeListHandler },
  { method: 'post', path: '/recipes', handler: createRecipeHandler },
  { method: 'get', path: '/recipes/:id', handler: getRecipeDetailHandler },
  { method: 'put', path: '/recipes/:id', handler: updateRecipeHandler },
  { method: 'delete', path: '/recipes/:id', handler: deleteRecipeHandler },
  { method: 'put', path: '/recipes/:id/status', handler: updateRecipeStatusHandler },
  { method: 'get', path: '/categories', handler: getCategoriesHandler },
  { method: 'post', path: '/categories', handler: createCategoryHandler },
  { method: 'put', path: '/categories/:id', handler: updateCategoryHandler },
  { method: 'delete', path: '/categories/:id', handler: deleteCategoryHandler },
  { method: 'get', path: '/ingredients', handler: getIngredientsHandler },
  { method: 'post', path: '/ingredients', handler: createIngredientHandler },
  { method: 'put', path: '/ingredients/:id', handler: updateIngredientHandler },
  { method: 'delete', path: '/ingredients/:id', handler: deleteIngredientHandler },
  { method: 'get', path: '/plans', handler: getPlanHandler },
  { method: 'post', path: '/plans/items', handler: addPlanItemHandler },
  { method: 'put', path: '/plans/items/:id', handler: updatePlanItemHandler },
  { method: 'put', path: '/plans/budget', handler: updatePlanBudgetHandler },
  { method: 'delete', path: '/plans/items/:id', handler: deletePlanItemHandler },
  { method: 'get', path: '/pantry', handler: getPantryHandler },
  { method: 'post', path: '/pantry', handler: createPantryHandler },
  { method: 'put', path: '/pantry/:id', handler: updatePantryHandler },
  { method: 'delete', path: '/pantry/:id', handler: deletePantryHandler },
  { method: 'get', path: '/shopping', handler: getShoppingHandler },
  { method: 'post', path: '/shopping/generate', handler: generateShoppingHandler },
  { method: 'post', path: '/shopping/items', handler: addShoppingItemHandler },
  { method: 'patch', path: '/shopping/items/:id', handler: patchShoppingItemHandler },
  { method: 'delete', path: '/shopping/items/:id', handler: deleteShoppingItemHandler },
  { method: 'post', path: '/shopping/:id/confirm', handler: confirmShoppingHandler },
  { method: 'get', path: '/shopping/account', handler: getShoppingAccountHandler },
  { method: 'post', path: '/shopping/account', handler: createShoppingAccountHandler },
  { method: 'post', path: '/shopping/account/items', handler: addShoppingAccountItemHandler },
  {
    method: 'patch',
    path: '/shopping/account/items/:id',
    handler: patchShoppingAccountItemHandler,
  },
  {
    method: 'delete',
    path: '/shopping/account/items/:id',
    handler: deleteShoppingAccountItemHandler,
  },
  { method: 'post', path: '/shopping/account/:id/confirm', handler: confirmShoppingAccountHandler },
  { method: 'get', path: '/expenses', handler: getExpensesHandler },
  // S9 家庭设置：成员数 / 周预算 / 忌口 / 常备调料
  { method: 'get', path: '/family', handler: getFamilyHandler },
  { method: 'put', path: '/family', handler: updateFamilyHandler },
  // S8 数据统计：只读统计接口（工作台概览随 R3 删除工作台一并移除）
  { method: 'get', path: '/stats/expense-trend', handler: getExpenseTrendHandler },
  { method: 'get', path: '/stats/nutrition', handler: getNutritionHandler },
  { method: 'get', path: '/stats/category-share', handler: getCategoryShareHandler },
  { method: 'get', path: '/stats/recipe-distribution', handler: getRecipeDistributionHandler },
  // S10 智能配菜：规则推荐（读取库存 / 家庭设置 / 本周计划）
  { method: 'post', path: '/ai/recommend', handler: recommendHandler },
  { method: 'post', path: '/auth/login', handler: loginHandler },
  { method: 'get', path: '/auth/me', handler: getMeHandler },
]

// 把带动态段的路由路径编译成正则 + 参数名：
// '/recipes/:id' → { keys: ['id'], regex: /^\/recipes\/([^/]+)\/?$/ }
function compileRoutePath(path) {
  const keys = []
  const segments = path
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      if (segment.startsWith(':')) {
        keys.push(segment.slice(1))
        return '([^/]+)'
      }
      // 静态段：转义正则特殊字符后原样匹配
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
  return { keys, regex: new RegExp(`^/${segments.join('/')}/?$`) }
}

const compiledRoutes = routes.map((route) => ({ ...route, ...compileRoutePath(route.path) }))

/**
 * 匹配请求路由
 * 先做静态路径精确匹配（保证 /recipes 不会被 /recipes/:id 抢走），再按顺序匹配动态路由
 * @param {string} method 请求方法（小写）
 * @param {string} path 请求路径（不含查询串）
 * @returns {{ route: object, params: object } | null}
 */
function findRoute(method, path) {
  const staticRoute = routes.find((item) => item.method === method && item.path === path)
  if (staticRoute) return { route: staticRoute, params: {} }

  for (const item of compiledRoutes) {
    if (item.method !== method) continue
    const result = item.regex.exec(path)
    if (!result) continue
    const params = {}
    item.keys.forEach((key, index) => {
      params[key] = result[index + 1]
    })
    return { route: item, params }
  }
  return null
}

// 读取注入的模拟状态码：优先请求头 x-mock-status，其次查询参数 _mockStatus
function getInjectedStatus(config) {
  const headers = config.headers || {}
  // config.headers 在 axios 里是 AxiosHeaders 实例（有 get 方法），这里同时兼容普通对象写法
  const headerValue =
    typeof headers.get === 'function' ? headers.get('x-mock-status') : headers['x-mock-status']
  const status = Number(headerValue || config.params?._mockStatus || 0)
  return Number.isFinite(status) && status > 0 ? status : 0
}

// 构造成功响应：结构必须与 axios 的响应对象一致，拦截器才能拿到 res.data
function buildSuccessResponse(config, data) {
  return { data, status: 200, statusText: 'OK', headers: {}, config, request: {} }
}

// 构造失败响应：模仿 axios 在 HTTP 非 2xx 时的行为（reject 一个带 response 的 AxiosError），
// 这样 S2 才能按 err.response.status === 401 做登录拦截
function buildErrorResponse(config, status, message) {
  const response = {
    data: { code: status, message },
    status,
    statusText: 'ERROR',
    headers: {},
    config,
    request: {},
  }
  return new AxiosError(message || 'Mock 请求失败', String(status), config, null, response)
}

// axios 自定义 adapter：返回 Promise；成功 resolve 响应对象，失败 reject AxiosError
export default async function mockAdapter(config) {
  // 1. 模拟网络延迟（真实项目里这里就是等网络返回）
  await new Promise((resolve) => setTimeout(resolve, MOCK_DELAY))

  const method = String(config.method || 'get').toLowerCase()
  const path = String(config.url || '').split('?')[0]
  const matched = findRoute(method, path)

  // 2. 错误注入：用于验证拦截器的错误分支（例如注入 500 时页面是否弹 ElMessage.error）
  const injectedStatus = getInjectedStatus(config)
  if (injectedStatus) {
    return Promise.reject(buildErrorResponse(config, injectedStatus, MOCK_MESSAGES[injectedStatus]))
  }

  // 3. 未定义的接口：返回 404 + 控制台警告，方便第一时间发现接口路径写错
  if (!matched) {
    console.warn(`[mock] 未定义的接口：${method.toUpperCase()} ${path}`)
    return Promise.reject(buildErrorResponse(config, 404, '接口不存在（mock 未定义）'))
  }

  // 4. 正常处理：handler 内抛错按错误类型区分处理，保证页面拿到统一的结构
  try {
    // 第二个参数是路径参数（如 { id: '3' }），静态路由时为空对象
    // R1 起支持 async handler：导入菜谱详情需要动态 import，adapter 统一 await
    const data = await matched.route.handler(config, matched.params)
    // 关键：返回前深拷贝，模拟真实 HTTP 的"序列化边界"。
    // 否则 mock 内存对象会和页面状态共享引用——页面改数据、mock 也同步变，
    // 会导致「后端接口已经改过值，前端再赋同样值不触发响应式」这类假象（采购清单勾选就踩过）。
    return Promise.resolve(
      buildSuccessResponse(config, { code: 0, message: 'ok', data: deepClone(data) }),
    )
  } catch (error) {
    // 业务错误：HTTP 200 + code != 0（如登录密码错误），交给响应拦截器的业务失败分支
    if (error.businessCode) {
      return Promise.resolve(
        buildSuccessResponse(config, { code: error.businessCode, message: error.message }),
      )
    }
    // HTTP 错误：真正返回非 2xx（如 token 失效的 401），交给响应拦截器的错误分支
    if (error.httpStatus) {
      return Promise.reject(buildErrorResponse(config, error.httpStatus, error.message))
    }
    // 其它未知异常：统一按 500 处理
    console.warn(`[mock] 接口处理异常：${method.toUpperCase()} ${path}`, error)
    return Promise.reject(buildErrorResponse(config, 500, MOCK_MESSAGES[500]))
  }
}
