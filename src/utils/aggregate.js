// 采购清单聚合引擎（S7 核心算法，纯函数：给定输入 → 返回清单，不读写任何外部状态）
// R5 最终口径（已移除库存抵扣），8 个步骤全部在本文件内完成：
//   ① 收集：遍历计划 → 菜谱食材 ×（份数 / 默认份数），四舍五入成整数
//   ② 归一：别名 → 标准食材（西红柿 → 番茄）
//   ③ 排除水类：自来水 / 清水 / 开水 / 热水等不采购
//   ④ 调味按需：品类 id=6 的调味类不识别份量，归入「调味」分组显示「按需购买」
//   ⑤ 合并换算：可换算单位（g/kg、ml/L）归一并累加；计数单位（个/根/把…）按食材品类单独成行
//   ⑥ 过滤：排除常备调料、忌口食材（名称/别名归一后匹配）
//   ⑦ 分组 + 来源：按食材品类分组、组内数量降序；每一行记录来源菜谱 sources
//   ⑧ 计价：数量 × 均价（全程整数克/毫升 + 整数分，避免浮点误差）
// 说明：库存（冰箱）不参与采购抵扣（R5 验收要求），冰箱只用于「现有食材可做」与智能配菜打分。
import { canMerge, getBaseUnit, normalize, toDisplay } from '@/utils/unit'

// 无结构化用量分组的展示名（菜谱没有提供数量的食材放这里）
export const UNMERGEABLE_GROUP_NAME = '未提供用量（按需购买）'

// 水及水类调味料：不进入采购清单（R5 验收意见）
const WATER_NAME_REGEX =
  /^(自来水|白开水|凉白开|温开水|清水|开水|热水|温水|凉水|冷水|冰水|饮用水|纯净水|矿泉水|水)$/

// 调味类食材（品类 id=6）：一律按需购买，不识别具体用量
const CONDIMENT_CATEGORY_ID = 6

/** 数字展示：保留两位再去掉末尾 0（1.20 → 1.2） */
function formatNumber(value) {
  return value.toFixed(2).replace(/\.?0+$/, '')
}

/**
 * 构建「名称/别名 → 标准食材」索引：用于把 "西红柿" 这类别名归一成标准食材「番茄」
 * @param {object} ingredientMap id → 食材对象
 * @returns {{ byName: Map<string, object>, byId: Map<number, object> }}
 */
function buildIngredientIndex(ingredientMap) {
  const byName = new Map()
  const byId = new Map()
  Object.values(ingredientMap).forEach((ingredient) => {
    byId.set(Number(ingredient.id), ingredient)
    // 标准名 + 全部别名都指向同一个食材对象
    byName.set(ingredient.name, ingredient)
    ingredient.aliases?.forEach((alias) => byName.set(alias, ingredient))
  })
  return { byName, byId }
}

/**
 * 把配置里的"名称"（常备调料 / 忌口）解析成食材 id 集合；解析不到的忽略
 * @param {string[]} names 名称或别名列表
 * @param {Map<string, object>} byName 名称索引
 * @returns {Set<number>}
 */
function resolveNameSet(names, byName) {
  const ids = new Set()
  names.forEach((name) => {
    const ingredient = byName.get(name)
    if (ingredient) ids.add(Number(ingredient.id))
  })
  return ids
}

/**
 * 计算一条采购项金额（分）
 * 约定：pricePerUnit 单位是「分 / 计价单位」——g/ml 按每 1000 单位，个按每个
 * @param {object} ingredient 食材
 * @param {number} amount 基准单位数量（整数）
 * @param {string} unit 基准单位
 * @returns {number} 金额（分，整数）
 */
function calcItemPriceFen(ingredient, amount, unit) {
  const price = Number(ingredient.pricePerUnit) || 0
  if (unit === 'g' || unit === 'ml') return Math.round((price * amount) / 1000)
  // 个 等计数单位：pricePerUnit 就是每个的价格
  return Math.round(price * amount)
}

/**
 * 聚合采购清单（纯函数）
 * @param {object} input 输入数据
 * @param {Array<{ recipeId:number|string, servings:number, date?:string, mealType?:string }>} input.weekItems 本周计划项
 * @param {object} input.recipeMap id → { baseServings, ingredients: [{ ingredientId?, name?, amount, unit, perServings? }] }
 * @param {object} input.ingredientMap id → { id, name, aliases, unitBase, pricePerUnit, categoryId }
 * @param {Array<{ id:number|string, name:string }>} [input.categories] 食材品类（决定分组顺序与名称）
 * @param {string[]} [input.defaultPantry] 家庭常备调料名（可用别名，如 油/盐/糖）
 * @param {string[]} [input.preferences] 忌口食材名（可用别名）
 * @returns {{
 *   groups: Array<{ categoryId:number|string, categoryName:string, items:Array<object> }>,
 *   unmergeableGroup: { categoryName:string, items:Array<object> },
 *   summary: { itemCount:number, groupCount:number, recipeCount:number, estAmountFen:number }
 * }}
 */
export function aggregateShoppingList({
  weekItems = [],
  recipeMap = {},
  ingredientMap = {},
  categories = [],
  defaultPantry = [],
  preferences = [],
} = {}) {
  const { byName, byId } = buildIngredientIndex(ingredientMap)

  // ===== ⑤ 过滤所需：常备调料 / 忌口 的食材 id 集合 =====
  const pantryIds = resolveNameSet(defaultPantry, byName)
  const preferenceIds = resolveNameSet(preferences, byName)

  // ===== ① 收集 + ② 归一 + ③ 合并（重量/体积） =====
  // key = 食材id + 基准单位 → 需要购买的数量（整数最小单位）
  const mergedMap = new Map()
  // 不可换算/无用量：key = 食材id + 单位 → { ingredient, amount, unit, isUnknownAmount, recipes:Set }
  // R5：无用量（amount 为空）进「按需购买」组；有明确数量但单位不可换算（个/根/把…）按品类单独成行
  const unmergeableMap = new Map()
  // 参与聚合的菜谱 id（用于 summary.recipeCount）
  const recipeIds = new Set()

  // 把一条不可换算/无用量记录并入 Map（同食材同单位合并数量，来源菜谱去重）
  // forceCategory=true：仍放回该食材所属品类分组，但按需购买、不显示数量（调味类）
  const addUnmergeablePart = (
    ingredient,
    amount,
    unit,
    recipeTitle,
    isUnknownAmount,
    forceCategory = false,
  ) => {
    const key = `${ingredient.id}__${isUnknownAmount ? 'unknown' : unit}`
    const current = unmergeableMap.get(key) || {
      ingredient,
      amount: 0,
      unit,
      isUnknownAmount,
      forceCategory,
      recipes: new Set(),
    }
    current.amount += amount
    if (recipeTitle) current.recipes.add(recipeTitle)
    unmergeableMap.set(key, current)
  }

  weekItems.forEach((weekItem) => {
    const recipe = recipeMap[weekItem.recipeId]
    if (!recipe) return
    recipeIds.add(Number(weekItem.recipeId))
    // 来源菜谱名：用于采购清单展示"这道食材来自哪些菜"
    const recipeTitle = recipe.title || ''

    // 份数比例：计划份数 / 配方默认份数；保留乘法后再四舍五入成整数
    const servings = Number(weekItem.servings) || 0
    const baseServings = Number(recipe.baseServings) || 1
    const ratio = servings / baseServings

    recipe.ingredients.forEach((row) => {
      // ② 归一：优先用 ingredientId；没有 id 时按名称/别名反查（支持"西红柿/番茄"合并）
      const ingredient = row.ingredientId
        ? byId.get(Number(row.ingredientId))
        : byName.get(row.name)
      if (!ingredient) return
      const ingredientId = Number(ingredient.id)

      // ⑤ 过滤：常备调料 / 忌口 不出现在采购清单里
      if (pantryIds.has(ingredientId) || preferenceIds.has(ingredientId)) return
      // 水（自来水/开水/热水等）一律不采购
      if (WATER_NAME_REGEX.test(ingredient.name)) return
      // R5：调味类食材一律按需购买，不识别份量；仍归入「调味」品类组
      if (Number(ingredient.categoryId) === CONDIMENT_CATEGORY_ID) {
        addUnmergeablePart(ingredient, 0, '', recipeTitle, true, true)
        return
      }

      // × 份数：先算再多四舍五入到整数（用量一律整数克/毫升，避免浮点误差）
      const amountValue = Number(row.amount)
      const hasAmount =
        row.amount !== null &&
        row.amount !== undefined &&
        Number.isFinite(amountValue) &&
        amountValue > 0
      // R5：没有结构化用量的菜谱，食材仍要出现在「按需购买」组（不丢弃、不参与计价）
      if (!hasAmount) {
        // 显式 0 视为无效用量直接跳过；空值/文字用量进入按需购买
        if (row.amount !== null && row.amount !== undefined) return
        addUnmergeablePart(ingredient, 0, '', recipeTitle, true)
        return
      }
      const rawAmount = Math.round(amountValue * ratio)
      if (rawAmount <= 0) return

      // ④ 换算：单位与食材基准单位可换算 → 归一到基准单位参与合并
      if (canMerge(row.unit, ingredient.unitBase)) {
        const normalized = normalize(rawAmount, row.unit)
        const baseUnit = getBaseUnit(row.unit)
        const key = `${ingredient.id}__${baseUnit}`
        const current = mergedMap.get(key) || {
          ingredient,
          unit: baseUnit,
          amount: 0,
          recipes: new Set(),
        }
        current.amount += normalized.amount
        if (recipeTitle) current.recipes.add(recipeTitle)
        mergedMap.set(key, current)
        return
      }

      // 不可换算单位（如 生姜 3 片 / 大葱 1 根）：先记录，后面按食材品类单独成行
      addUnmergeablePart(ingredient, rawAmount, row.unit, recipeTitle, false)
    })
  })

  // ===== ⑤ 过滤 + ⑦ 计价 =====
  const categoryMap = new Map(categories.map((category) => [Number(category.id), category]))
  const groupedItems = new Map() // categoryId → items[]

  mergedMap.forEach((merged) => {
    const { ingredient } = merged
    const ingredientId = Number(ingredient.id)

    // ⑤ 过滤：常备调料 / 忌口 不出现在采购清单里
    if (pantryIds.has(ingredientId) || preferenceIds.has(ingredientId)) return

    // ⑦ 计价：整数数量 × 均价；价格同样用整数分
    const priceFen = calcItemPriceFen(ingredient, merged.amount, merged.unit)
    const categoryId = Number(ingredient.categoryId)
    const items = groupedItems.get(categoryId) || []
    items.push({
      key: `${ingredientId}__${merged.unit}`,
      ingredientId,
      name: ingredient.name,
      amount: merged.amount,
      unit: merged.unit,
      display: toDisplay(merged.amount, merged.unit),
      priceFen,
      // 来源菜谱：可购买分类同样备注来源（R5 验收意见）
      sources: [...merged.recipes],
    })
    groupedItems.set(categoryId, items)
  })

  // ===== ⑦ 分组 + 组内数量降序 =====
  const groups = []
  groupedItems.forEach((items, categoryId) => {
    // 组内按数量降序（同数量时按名称，保证结果稳定可断言）
    items.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
    groups.push({
      categoryId,
      categoryName: categoryMap.get(categoryId)?.name || '其他',
      items,
    })
  })
  // 分组顺序跟随品类字典顺序（id 小在前）
  groups.sort((a, b) => Number(a.categoryId) - Number(b.categoryId))

  // 不可换算/无用量：有明确数量的计数单位按品类单独成行；没有用量的进「按需购买」组
  const unmergeableItems = []
  unmergeableMap.forEach((entry) => {
    const ingredientId = Number(entry.ingredient.id)
    // 常备调料 / 忌口同样要过滤掉
    if (pantryIds.has(ingredientId) || preferenceIds.has(ingredientId)) return

    // 有数量但单位与基准单位不可换算（如 洋葱 1 个）→ 放回对应食材品类，保留数量
    if (!entry.isUnknownAmount) {
      const categoryId = Number(entry.ingredient.categoryId)
      let group = groups.find((item) => Number(item.categoryId) === categoryId)
      if (!group) {
        group = {
          categoryId,
          categoryName: categoryMap.get(categoryId)?.name || '其他',
          items: [],
        }
        groups.push(group)
      }
      group.items.push({
        key: `${ingredientId}__${entry.unit}`,
        ingredientId,
        name: entry.ingredient.name,
        amount: entry.amount,
        unit: entry.unit,
        display: `${entry.amount} ${entry.unit}`,
        // 计数单位无法按 g/ml 均价准确计价 → 金额按 0 计
        priceFen: 0,
        // 来源菜谱：分类食材行也要展示来源
        sources: [...entry.recipes],
      })
      return
    }

    // 调味类：按需购买，但仍归入「调味」品类组
    if (entry.forceCategory) {
      const categoryId = Number(entry.ingredient.categoryId)
      let group = groups.find((item) => Number(item.categoryId) === categoryId)
      if (!group) {
        group = {
          categoryId,
          categoryName: categoryMap.get(categoryId)?.name || '其他',
          items: [],
        }
        groups.push(group)
      }
      group.items.push({
        key: `${ingredientId}__condiment`,
        ingredientId,
        name: entry.ingredient.name,
        amount: 0,
        unit: '',
        display: '按需购买',
        note: '按需购买',
        isUnknownAmount: true,
        priceFen: 0,
        sources: [...entry.recipes],
      })
      return
    }

    unmergeableItems.push({
      ingredientId,
      name: entry.ingredient.name,
      amount: 0,
      unit: '',
      display: '按需购买',
      // 无用量无法按均价计价 → 标 0 并提示"按需购买"
      priceFen: 0,
      note: '按需购买',
      // R5：来源菜谱（可能多道菜共用同一食材），用于按需购买组展示
      isUnknownAmount: true,
      sources: [...entry.recipes],
    })
  })
  // 新增的计数单位条目也要参与组内排序；分组顺序仍按品类 id
  groups.forEach((group) => {
    group.items.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
  })
  groups.sort((a, b) => Number(a.categoryId) - Number(b.categoryId))
  unmergeableItems.sort((a, b) => a.name.localeCompare(b.name))

  // ===== 汇总 =====
  const mergedItemCount = groups.reduce((sum, group) => sum + group.items.length, 0)
  const estAmountFen = groups.reduce(
    (sum, group) => sum + group.items.reduce((groupSum, item) => groupSum + item.priceFen, 0),
    0,
  )

  return {
    groups,
    unmergeableGroup: {
      categoryName: UNMERGEABLE_GROUP_NAME,
      items: unmergeableItems,
    },
    summary: {
      // 清单条目数（可购买条目 + 不可换算条目）
      itemCount: mergedItemCount + unmergeableItems.length,
      groupCount: groups.length,
      recipeCount: recipeIds.size,
      estAmountFen,
    },
  }
}

// 供外部断言/调试使用的格式化方法（避免页面里再写浮点运算）
export { formatNumber }
