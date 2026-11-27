/**
 * R0 数据底座 · 食材字典合并与生成
 * 原理：优先复用项目现有 75 条食材字典（名称/别名/品类/单位/单价/保质期口径一致），
 * 新出现在 HowToCook/cook 里的食材才生成新条目（id 从 1001 起，避免与现有 1–75 碰撞）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  CATEGORY_DEFAULT_PRICE,
  CATEGORY_DEFAULT_PRICE_PER_ITEM,
  DEMO_PRICE_TABLE,
  EXTRA_ALIASES,
  GENERATED_INGREDIENT_ID_START,
  ING_CATEGORY,
} from './constants.mjs'
import {
  baseIngredientName,
  guessCategoryFromKeywords,
  isPlausibleIngredientName,
  parseAmount,
} from './units.mjs'

const SCRIPT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const EXISTING_INGREDIENTS_PATH = join(SCRIPT_ROOT, 'src', 'mock', 'data', 'ingredients.json')

// 品类 id → 品类 key（用于按品类默认价兜底）
const CATEGORY_KEY_BY_ID = {
  [ING_CATEGORY.vegetable.id]: 'vegetable',
  [ING_CATEGORY.meat.id]: 'meat',
  [ING_CATEGORY.aquatic.id]: 'aquatic',
  [ING_CATEGORY.eggMilk.id]: 'eggMilk',
  [ING_CATEGORY.staple.id]: 'staple',
  [ING_CATEGORY.condiment.id]: 'condiment',
  [ING_CATEGORY.other.id]: 'other',
  [ING_CATEGORY.fruit.id]: 'fruit',
}

// cook food.json 的分组 → 项目品类 id
const FOOD_GROUP_TO_CATEGORY = {
  vegetable: ING_CATEGORY.vegetable.id,
  meat: ING_CATEGORY.meat.id,
  staple: ING_CATEGORY.staple.id,
  tools: null,
}

// 液体类食材：优先按 ml 作为基准单位
const LIQUID_NAME_REGEX = /油|酱油|醋|料酒|黄酒|酒|汁|奶|水|汤|蜂蜜|椰浆|鱼露|味淋/
// 固体油脂：名称带「油」但实际按克计（避免黄油/猪油被误判为液体）
const SOLID_FAT_REGEX = /黄油|猪油|牛油|椰子油|起酥油|固体油/

// 个数类单位（用于推断基准单位）
const COUNT_UNIT_SET = new Set([
  '个',
  '根',
  '只',
  '片',
  '把',
  '颗',
  '枚',
  '瓣',
  '支',
  '条',
  '朵',
  '粒',
  '块',
  '张',
])

/** 读取项目现有食材字典 */
export function loadExistingIngredients() {
  return JSON.parse(readFileSync(EXISTING_INGREDIENTS_PATH, 'utf8').replace(/^\uFEFF/, ''))
}

/** 统一名称：去括号说明、去空白 */
function normalizeName(raw) {
  return baseIngredientName(raw).replace(/\s+/g, '')
}

/**
 * 构建完整食材字典。
 * @param {object} options
 * @param {Array} options.htcRecipes 解析后的 HowToCook 菜谱（含 ingredients[].unitRaw）
 * @param {Array} options.cookRows cook CSV 行（含 stuff 主料名）
 * @param {object} options.cookAliases cook 别名表
 * @param {object} options.shelfLife cook 保质期表
 * @param {Map} options.foodGroups cook food.json 的 名称→分组
 * @returns {{newIngredients: Array, resolve: Function, stats: object}}
 */
export function buildDictionary({ htcRecipes, cookRows, cookAliases, shelfLife, foodGroups }) {
  const existing = loadExistingIngredients()
  const existingByName = new Map()
  const aliasMap = new Map() // 任意名称/别名 → 标准名（优先现有字典）

  for (const entry of existing) {
    existingByName.set(entry.name, entry)
    aliasMap.set(entry.name, entry.name)
    for (const alias of entry.aliases || []) aliasMap.set(alias, entry.name)
  }
  // cook 别名表补位（不覆盖现有字典的映射）
  for (const [alias, standard] of Object.entries(EXTRA_ALIASES)) {
    if (!aliasMap.has(alias)) aliasMap.set(alias, standard)
  }
  for (const [alias, standard] of Object.entries(cookAliases || {})) {
    if (!aliasMap.has(alias)) aliasMap.set(alias, standard)
  }

  // 1. 收集所有原料名及观测到的原始单位
  const observations = new Map() // 标准名 → { units:Set, raws:Set }
  const collect = (rawName, rawUnit) => {
    const normalized = normalizeName(rawName)
    if (!normalized) return
    const standard = aliasMap.get(normalized) || normalized
    if (!observations.has(standard))
      observations.set(standard, { units: new Set(), raws: new Set() })
    const slot = observations.get(standard)
    slot.raws.add(normalized)
    if (rawUnit) slot.units.add(rawUnit)
  }
  for (const recipe of htcRecipes) {
    for (const ingredient of recipe.ingredients) {
      if (!isPlausibleIngredientName(ingredient.name)) continue
      collect(ingredient.name, parseAmount(ingredient.amountText || '')?.unitRaw || null)
    }
    // 计算章节里出现、原料没列出的名称也要进字典（否则详情里的 ingredientId 会缺）
    for (const calc of recipe.calcEntries || []) {
      if (!isPlausibleIngredientName(calc.name)) continue
      collect(calc.name, parseAmount(calc.amountText || '')?.unitRaw || null)
    }
  }
  for (const row of cookRows) {
    for (const name of row.stuff) collect(name, null)
  }

  // 2. 生成新条目（现有字典命中的不重复生成）
  const newIngredients = []
  let nextId = GENERATED_INGREDIENT_ID_START
  for (const [standard, observation] of observations) {
    if (existingByName.has(standard)) continue
    const categoryId = guessCategory(standard, observation, foodGroups)
    const unitBase = inferUnitBase(standard, observation)
    const categoryKey = CATEGORY_KEY_BY_ID[categoryId] || 'other'
    newIngredients.push({
      id: nextId,
      name: standard,
      categoryId,
      unitBase,
      pricePerUnit: inferPrice(standard, observation, unitBase, categoryKey),
      aliases: collectAliases(standard, observation, aliasMap),
      shelfLifeDays: inferShelfLife(standard, observation, shelfLife),
      source: 'generated',
    })
    nextId += 1
  }
  const generatedByName = new Map(newIngredients.map((item) => [item.name, item]))

  // 3. 名称解析：原始名 → 标准名 + ingredientId + 品类（供菜谱详情写入 ingredientId）
  const resolveCache = new Map()
  const resolve = (rawName) => {
    const normalized = normalizeName(rawName)
    if (!normalized)
      return { standardName: '', ingredientId: null, categoryId: ING_CATEGORY.other.id }
    if (resolveCache.has(normalized)) return resolveCache.get(normalized)
    const standard = aliasMap.get(normalized) || normalized
    const existingEntry = existingByName.get(standard)
    let result
    if (existingEntry) {
      result = {
        standardName: standard,
        ingredientId: existingEntry.id,
        categoryId: existingEntry.categoryId,
        unitBase: existingEntry.unitBase,
      }
    } else {
      const generated = generatedByName.get(standard)
      result = generated
        ? {
            standardName: standard,
            ingredientId: generated.id,
            categoryId: generated.categoryId,
            unitBase: generated.unitBase,
          }
        : {
            standardName: standard,
            ingredientId: null,
            categoryId: guessCategory(standard, observations.get(standard), foodGroups),
          }
    }
    resolveCache.set(normalized, result)
    return result
  }

  return {
    newIngredients,
    resolve,
    stats: {
      existingCount: existing.length,
      generatedCount: newIngredients.length,
      observedNames: observations.size,
    },
  }
}

/** 判断品类：关键词 → cook food 分组 → 其他 */
function guessCategory(standardName, observation, foodGroups) {
  const keywordCategory = guessCategoryFromKeywords(standardName)
  if (keywordCategory) return keywordCategory
  for (const raw of observation?.raws || [standardName]) {
    const group = foodGroups.get(raw) || foodGroups.get(standardName)
    if (group && FOOD_GROUP_TO_CATEGORY[group]) return FOOD_GROUP_TO_CATEGORY[group]
  }
  return ING_CATEGORY.other.id
}

/** 推断基准单位：液体 → ml；观测到个数单位占优 → 个；否则 g */
function inferUnitBase(standardName, observation) {
  if (SOLID_FAT_REGEX.test(standardName)) return 'g'
  if (LIQUID_NAME_REGEX.test(standardName)) return 'ml'
  const units = [...(observation?.units || [])]
  const countHits = units.filter((unit) => COUNT_UNIT_SET.has(unit)).length
  const mlHits = units.filter((unit) => ['ml', '毫升', 'L', '升'].includes(unit)).length
  if (mlHits > 0 && mlHits >= countHits) return 'ml'
  if (countHits > 0) return '个'
  return 'g'
}

/** 演示单价：优先演示价目表，其次按品类默认价 */
function inferPrice(standardName, observation, unitBase, categoryKey) {
  const tablePrice = DEMO_PRICE_TABLE[standardName]
  if (tablePrice) return tablePrice
  for (const raw of observation?.raws || []) {
    if (DEMO_PRICE_TABLE[raw]) return DEMO_PRICE_TABLE[raw]
  }
  if (unitBase === '个') return CATEGORY_DEFAULT_PRICE_PER_ITEM[categoryKey] || 200
  return CATEGORY_DEFAULT_PRICE[categoryKey] || 1000
}

/** 保质期：cook 保质期表（按标准名/原始名匹配），兜底默认 5 天 */
function inferShelfLife(standardName, observation, shelfLife) {
  const items = shelfLife?.items || {}
  if (items[standardName] !== undefined) return items[standardName]
  for (const raw of observation?.raws || []) {
    if (items[raw] !== undefined) return items[raw]
  }
  return shelfLife?.default ?? 5
}

/** 收集新食材的别名：观测到的原始写法 + cook 别名表里指向它的别名 */
function collectAliases(standardName, observation, aliasMap) {
  const aliases = new Set()
  for (const raw of observation?.raws || []) {
    if (raw !== standardName) aliases.add(raw)
  }
  for (const [alias, standard] of aliasMap) {
    if (standard === standardName && alias !== standardName) aliases.add(alias)
  }
  return [...aliases].slice(0, 6)
}
