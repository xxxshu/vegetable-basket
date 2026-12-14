// 采购聚合纯函数：不查数据库或当前日期，只处理调用方传入的计划、可用库存和字典。
// 服务端先筛选今天到周日的未做份数及有效库存；这里按配方缩放、扣除兼容库存、过滤并分组。
import { canMerge, getBaseUnit, normalize, toDisplay } from './unit.js'

// 无结构化用量分组的展示名（菜谱没有提供数量的食材放这里）
export const UNMERGEABLE_GROUP_NAME = '未提供用量（按需购买）'

// 水及水类调味料：不进入采购清单（R5 验收意见）
export const WATER_NAME_REGEX =
  /^(自来水|白开水|凉白开|温开水|清水|开水|热水|温水|凉水|冷水|冰水|饮用水|纯净水|矿泉水|沸水|冰块|水)$/

// 调味类食材（品类 id=6）：一律按需购买，不识别具体用量
export const CONDIMENT_CATEGORY_ID = 6

/**
 * 构建「名称/别名 → 标准食材」索引：用于把 "西红柿" 这类别名归一成标准食材「番茄」
 * @param {object} ingredientMap id → 食材对象
 * @param {Function} [normalizeName] 忌口可按字符归一；原采购和库存索引保持精确原名
 * @returns {{ byName: Map<string, object>, byId: Map<number, object> }}
 */
export function buildIngredientIndex(ingredientMap, normalizeName = (name) => name) {
  const byName = new Map()
  const byId = new Map()
  Object.values(ingredientMap).forEach((ingredient) => {
    byId.set(Number(ingredient.id), ingredient)
    // 同名别名保留先登记值；下方标准名覆盖别名，避免歧义。
    ingredient.aliases?.forEach((alias) => {
      const name = normalizeName(alias)
      if (name && !byName.has(name)) byName.set(name, ingredient)
    })
  })
  byId.forEach((ingredient) => byName.set(normalizeName(ingredient.name), ingredient))
  return { byName, byId }
}

/**
 * 把配置里的"名称"（常备调料）解析成食材 id 集合；解析不到的忽略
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
 * 聚合采购清单（纯函数）
 * @param {object} input 输入数据
 * @param {Array<{ recipeId:number|string, servings:number, date?:string, mealType?:string }>} input.weekItems 已筛好的采购计划项，servings 是未做份数
 * @param {object} input.recipeMap id → { baseServings, ingredients: [{ ingredientId?, name?, amount, unit, perServings? }] }
 * @param {object} input.ingredientMap id → { id, name, aliases, unitBase, categoryId }
 * @param {Array<{ ingredientId?:number|string|null, name?:string, amount:number, unit:string }>} [input.stock] 当前家庭可用的冰箱批次
 * @param {Array<{ id:number|string, name:string }>} [input.categories] 食材品类（决定分组顺序与名称）
 * @param {string[]} [input.defaultPantry] 家庭常备调料名（可用别名，如 油/盐/糖）
 * @returns {{
 *   groups: Array<{ categoryId:number|string, categoryName:string, items:Array<object> }>,
 *   unmergeableGroup: { categoryName:string, items:Array<object> },
 *   summary: { itemCount:number, groupCount:number, recipeCount:number }
 * }}
 */
export function aggregateShoppingList({
  weekItems = [],
  recipeMap = {},
  ingredientMap = {},
  stock = [],
  categories = [],
  defaultPantry = [],
} = {}) {
  const { byName, byId } = buildIngredientIndex(ingredientMap)

  // 用字典 ID 排除常备调料，同一食材即使用别名也不重复采购。
  const pantryIds = resolveNameSet(defaultPantry, byName)

  // 按食材 ID 和归一单位合并可用库存；字典外名称无法可靠匹配时不猜测抵扣。
  const stockMap = new Map()
  stock.forEach((row) => {
    const ingredient =
      (row.ingredientId != null && byId.get(Number(row.ingredientId))) || byName.get(row.name)
    const amount = Number(row.amount)
    const unit = typeof row.unit === 'string' ? row.unit : ''
    if (!ingredient || !unit || !Number.isFinite(amount) || amount <= 0) return

    // 重量和体积先归到 g/ml，同单位的计数库存仅与相同单位需求互相抵扣。
    const normalized = normalize(amount, unit)
    const key = `${Number(ingredient.id)}__${normalized.unit}`
    stockMap.set(key, (stockMap.get(key) || 0) + normalized.amount)
  })

  /** 只从相同食材及可比较单位的库存中扣减，不产生负采购量。 */
  const subtractStock = (ingredientId, unit, requiredAmount) => {
    const key = `${ingredientId}__${unit}`
    const availableAmount = stockMap.get(key) || 0
    const usedAmount = Math.min(availableAmount, requiredAmount)
    if (usedAmount > 0) stockMap.set(key, availableAmount - usedAmount)
    return requiredAmount - usedAmount
  }

  // 两张 Map 分开处理可换算的已知数量与保留原单位或按需购买的条目。
  // key = 食材id + 基准单位 → 汇总后的计划需求量（整数最小单位，尚未扣库存）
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
        : byName.get(row.standardName) || byName.get(row.name)
      if (!ingredient) return
      const ingredientId = Number(ingredient.id)

      // ⑤ 过滤：常备调料 不出现在采购清单里
      if (pantryIds.has(ingredientId)) return
      // 水（自来水/开水/热水等）一律不采购
      if (WATER_NAME_REGEX.test(ingredient.name)) return
      // R5：调味类食材一律按需购买，不识别份量；仍归入「调味」品类组
      if (Number(ingredient.categoryId) === CONDIMENT_CATEGORY_ID) {
        addUnmergeablePart(ingredient, 0, '', recipeTitle, true, true)
        return
      }

      // 先判断有没有结构化数值；缺量不是用量 0。
      const amountValue = Number(row.amount)
      const hasAmount =
        row.amount !== null &&
        row.amount !== undefined &&
        Number.isFinite(amountValue) &&
        amountValue > 0
      // 缺少结构化用量时保留食材和来源，归入按需购买。
      if (!hasAmount) {
        // 非空但无效的数量直接跳过，不当成有效的按需条目。
        if (row.amount !== null && row.amount !== undefined) return
        addUnmergeablePart(ingredient, 0, '', recipeTitle, true)
        return
      }
      // 配方数量 × 待做份数 ÷ 配方份数；目前在原单位上取整，再进行单位换算。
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
        // 食材和基准单位都相同才累加；同一道菜只留一份来源。
        current.amount += normalized.amount
        if (recipeTitle) current.recipes.add(recipeTitle)
        mergedMap.set(key, current)
        return
      }

      // 不可换算单位（如 生姜 3 片 / 大葱 1 根）：先记录，后面按食材品类单独成行
      addUnmergeablePart(ingredient, rawAmount, row.unit, recipeTitle, false)
    })
  })

  // 给已经合并好的明细补齐分类与展示单位；展示量不替代基准量。
  const categoryMap = new Map(categories.map((category) => [Number(category.id), category]))
  const groupedItems = new Map() // categoryId → items[]

  mergedMap.forEach((merged) => {
    const { ingredient } = merged
    const ingredientId = Number(ingredient.id)

    // ⑤ 过滤：常备调料 不出现在采购清单里
    if (pantryIds.has(ingredientId)) return

    // 已有库存覆盖需求时不生成采购项；不足时只展示缺少的整数基准单位数量。
    const amount = subtractStock(ingredientId, merged.unit, merged.amount)
    if (amount <= 0) return

    const categoryId = Number(ingredient.categoryId)
    const items = groupedItems.get(categoryId) || []
    items.push({
      key: `${ingredientId}__${merged.unit}`,
      ingredientId,
      name: ingredient.name,
      amount,
      unit: merged.unit,
      display: toDisplay(amount, merged.unit),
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
    // 常备调料同样要过滤掉
    if (pantryIds.has(ingredientId)) return

    // 有数量但单位与基准单位不可换算（如 洋葱 1 个）→ 放回对应食材品类，保留数量
    if (!entry.isUnknownAmount) {
      // 计数类等不可换算单位只按完全相同单位抵扣，不跨单位估算数量。
      const amount = subtractStock(ingredientId, entry.unit, entry.amount)
      if (amount <= 0) return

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
        amount,
        unit: entry.unit,
        display: `${amount} ${entry.unit}`,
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

  return {
    groups,
    unmergeableGroup: {
      categoryName: UNMERGEABLE_GROUP_NAME,
      items: unmergeableItems,
    },
    summary: {
      // 分类组已包含有明确数量的原单位条目；这里只额外加上独立的缺量分组。
      itemCount: mergedItemCount + unmergeableItems.length,
      groupCount: groups.length,
      recipeCount: recipeIds.size,
    },
  }
}
