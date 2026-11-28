/**
 * R5 数据重构 · 食材字典（分类 JSON + 先分类后查找）
 *
 * 旧方案的问题：所有食材混在一个全局别名表里，出现
 *   - 「草鱼」被并进「鱼」，采购清单显示「鱼」
 *   - 「白胡椒粉」被归到主食、「食用盐」没有归一到「盐」
 *   - 生成字典里混入「2cm / 小料 / 香叶两片」等解析残渣
 *
 * 新方案：
 *   1. 种子食材保留人工维护的品类/别名（scripts/data/ingredients.seed.json）；
 *   2. 所有食材输出按品类拆到 server/db/data/ingredients/*.json；
 *   3. 出现新食材名时先按关键词推断品类，再只在该品类里按名称/别名查找；
 *      找不到才在该品类下新建条目（不再跨品类做全局别名合并）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  CATEGORY_DEFAULT_PRICE,
  CATEGORY_DEFAULT_PRICE_PER_ITEM,
  DEMO_PRICE_TABLE,
  GENERATED_INGREDIENT_ID_START,
  ING_CATEGORY,
} from './constants.mjs'
import { classifyIngredientCategory, INGREDIENT_CATEGORY_FILES } from './ingredient-categories.mjs'
import { isPlausibleIngredientName } from './units.mjs'

const SCRIPT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SEED_PATH = join(SCRIPT_ROOT, 'scripts', 'data', 'ingredients.seed.json')

// 分类 id → 品类 key（用于默认价兜底）
const CATEGORY_KEY_BY_ID = Object.fromEntries(
  INGREDIENT_CATEGORY_FILES.map((item) => [item.id, item.key]),
)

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

// 明显不是食材的解析残渣（不能出现在分类 JSON / 设置下拉里）
const INVALID_NAME_REGEX =
  /^\d|\d|[a-zA-Z]|\p{Extended_Pictographic}|小料|适量|少许|若干|两片|一片|厘米|cm|左右|质量|基础量|喜欢的|可选|等|的|量$|[—–-]$|时候|家庭|数量|部分|方法|步骤|过程|时间|温度|状态|程度|全部|所有|下面|上面|以上|以下|足够|涂满|一面|可按|按个人|根据个人|口味|个人|可用|牛羊鱼虾|鸡蛋鸭蛋|豆块豆筋|鸵鸟蛋|生菜菠菜|纱布|玻璃杯|牙签|竹签|保鲜膜|锡纸|模具|锅|碗|盘|刀|铲|勺|烤箱|微波炉|冰箱|电饼铛|过滤袋|本菜谱|菜谱食材|菜码|菜料|叶菜类|蔬菜$|蔬菜碎叶|过滤豆浆渣|共需|总共|大约|各$|为$|这里以|这是$|按照$|如下$|未过期|一般|作为主食|作为小食|单人|男生|卖皮|打碎|量是仅仅|喜欢|原料|其他调料|调味品|调味料|风味调料|调$|高筋$|主料:|约$|三到|肉香味|肉汤汁|肉类$|肉粉$|克数|克称|量杯|量酒器|调酒杯|酒杯|杯$|碟|架$|笼|箱$|布$|汤匙|研杵|搅拌|雪克|吸管|过滤网|滤网|篦子|刨丝|擦丝|压汁|烘焙纸|铝箔|锡箔|披萨石|煲汤盅|小斧头|定时器|秒表|温度计|厨房秤|空气炸锅|电饭煲|高压锅|豆浆机|破壁机|料理机|榨汁机|打蛋器|刮刀|油纸|保鲜袋|密封|玻璃瓶|瓶子|盘子|夹子|漏勺|蒸笼|案板|砧板|擀面杖|刷子|手套|棉线|厨房纸|吸油纸|手指头|挽成结|半头|两头|共$|差不多|就行|燃气|遇水发光|簸箕/u

// 名称前的处理状态词：泡发好的海参 → 海参、煮熟的腊肉 → 腊肉
const LEADING_QUALIFIERS =
  /^(泡发好的|泡发过的|泡发的|泡好的|发好的|煮熟的|熟的|熟透的|冷冻的|解冻的|新鲜的|新鲜|无菌|无盐|原味|冷|纯|重|洗净的|沥干的|切好的|切碎的|拍碎的|大号的|小号的|去皮的|去骨的|去壳的|全脂|脱脂)/

// 名称前的动作词（计算章节偶有「煮玉米的时候」这类解析残渣）
const LEADING_VERBS =
  /^(煮|放入|加入|准备|使用|取出|倒入|加热|烧|蒸|炒|炸|烤|焖|炖|拌|洗|切|称|取|备|挖|盛|撒|淋|浇|焯|泡|腌|冷冻|解冻|下面|上面)/

/** 统一名称：去括号说明、去数量/状态前缀、去空白 */
function normalizeName(raw) {
  let name = String(raw || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .replace(LEADING_QUALIFIERS, '')
  // 原料清单偶有「未过期的一袋速冻水饺」「1袋半成品意大利面」这类数量/状态前缀
  name = name.replace(/^(未过期的|未开封的|解冻的|袋装的|一袋|两袋|半袋)/, '')
  name = name.replace(
    /^(\d+(?:\.\d+)?|[一二两三四五六七八九十半]+)(袋|包|盒|个|根|把|片|块|克|g|毫升|ml|斤|两|只|条|颗|张|杯|勺)/,
    '',
  )
  return name.trim()
}

/** 名称是否可以进入食材字典 */
const INVALID_EXACT_NAMES = new Set([
  '杯子',
  '捣药罐',
  '百味来',
  '打粉',
  '大冰块差不多就行',
  '混合馅',
  '绿叶',
  '带脚',
  '骨头',
  '面',
  '饭',
  '肉',
  '高筋',
  '炭火',
  '调味料',
  '调味品',
  '其他调料',
  '原料',
  '这是',
  '这里以',
  '按照',
  '如下',
  '未过期',
  '一般',
  '作为主食',
  '作为小食',
  '单人',
  '男生一般',
  '卖皮',
  '打碎',
  '量是仅仅',
  '喜欢',
  '箱',
  '冰',
  '冰块',
  '椒',
  '配菜',
  '菌菇',
  '为一人餐',
  '正好够',
  '分',
  '塑料簸箕',
  '水',
  '清水',
  '开水',
  '热水',
  '温水',
  '凉水',
  '冷水',
  '冰水',
  '沸水',
  '饮用水',
  '纯净水',
  '矿泉水',
  '自来水',
  '白开水',
  '凉白开',
  '凉白开水',
  '温开水',
])

/** 名称是否可以进入食材字典 */
function isValidIngredientName(name) {
  if (!name || name.length > 10) return false
  if (INVALID_EXACT_NAMES.has(name)) return false
  if (!isPlausibleIngredientName(name)) return false
  return !INVALID_NAME_REGEX.test(name)
}

/** 读取人工维护的种子食材（来源：当前项目 75 条 + R5 补充的常见食材） */
export function loadSeedIngredients() {
  return JSON.parse(readFileSync(SEED_PATH, 'utf8').replace(/^\uFEFF/, ''))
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

/** 把字典条目转成菜谱解析结果 */
function toResolveResult(entry) {
  return {
    standardName: entry.name,
    ingredientId: entry.id,
    categoryId: entry.categoryId,
    unitBase: entry.unitBase,
  }
}

/**
 * 构建分类食材字典。
 * @param {object} options
 * @param {Array} options.htcRecipes 解析后的 HowToCook 菜谱（含 ingredients[].name）
 * @param {Array} options.cookRows cook CSV 行（含 stuff 主料名）
 * @param {object} options.shelfLife cook 保质期表
 * @param {Map} options.foodGroups cook food.json 分组（仅在关键词不可用时兜底）
 * @returns {{
 *   categories: Array<{key:string,file:string,id:number,name:string,items:Array<object>}>,
 *   resolve: Function,
 *   stats: object
 * }}
 */
export function buildDictionary({ htcRecipes, cookRows, shelfLife }) {
  // 1. 初始化 8 个品类容器（种子条目直接落到对应品类）
  const categoryById = new Map(
    INGREDIENT_CATEGORY_FILES.map((file) => [file.id, { ...file, items: [], byName: new Map() }]),
  )
  const seedAliasMap = new Map()
  const seed = loadSeedIngredients()
  for (const entry of seed) {
    const category =
      categoryById.get(Number(entry.categoryId)) || categoryById.get(ING_CATEGORY.other.id)
    const normalizedEntry = { ...entry, source: entry.source || 'seed' }
    category.items.push(normalizedEntry)
    for (const name of [entry.name, ...(entry.aliases || [])]) {
      const normalized = normalizeName(name)
      if (!normalized) continue
      category.byName.set(normalized, normalizedEntry)
      seedAliasMap.set(normalized, normalizedEntry)
    }
  }

  // 2. 收集所有出现过的原料名与单位（只收集合法名称）
  const observations = new Map() // 名称 → { units:Set, raws:Set }
  const collect = (rawName, rawUnit) => {
    const normalized = normalizeName(rawName)
    if (!isValidIngredientName(normalized)) return
    if (!observations.has(normalized))
      observations.set(normalized, { units: new Set(), raws: new Set() })
    const slot = observations.get(normalized)
    slot.raws.add(normalized)
    if (rawUnit) slot.units.add(rawUnit)
  }
  for (const recipe of htcRecipes) {
    for (const ingredient of recipe.ingredients) collect(ingredient.name, null)
    for (const calc of recipe.calcEntries || []) collect(calc.name, null)
  }
  for (const row of cookRows) {
    for (const name of row.stuff) collect(name, null)
  }

  // 3. 先分类后查找：种子别名 → 品类内名称/别名 → 品类内新建
  const resolveMap = new Map()
  let nextId = GENERATED_INGREDIENT_ID_START
  let generatedCount = 0

  const createGeneratedEntry = (name, category, observation) => {
    const categoryKey = CATEGORY_KEY_BY_ID[category.id] || 'other'
    const unitBase = inferUnitBase(name, observation)
    const entry = {
      id: nextId++,
      name,
      categoryId: category.id,
      unitBase,
      pricePerUnit: inferPrice(name, observation, unitBase, categoryKey),
      aliases: [],
      shelfLifeDays: inferShelfLife(name, observation, shelfLife),
      source: 'generated',
    }
    category.items.push(entry)
    category.byName.set(name, entry)
    generatedCount += 1
    return entry
  }

  // 名称候选：处理「A或B」「A/B」「煮玉米的时候」「干辣椒2-」这类原始写法
  const makeNameCandidates = (rawName) => {
    const base = normalizeName(rawName)
    const candidates = []
    const seen = new Set()
    const stripDecorations = (value) =>
      String(value || '')
        // 去中文/英文两端括号和标点
        .replace(/^[（(【[「『\s\-—_]+/, '')
        .replace(/[）)】\]」』\s\-—_°]+$/, '')
        // 去「两片/1根/半根/200g/半瓶」等数量后缀（原料名里偶有数量）
        .replace(
          /(半|一|两|二|三|四|五|六|七|八|九|十|几|\d+)(个|根|片|块|只|把|颗|瓣|支|条|朵|粒|张|杯|勺|茶匙|汤匙|小勺|大勺|克|g|毫升|ml|斤|瓶|罐|听|盒|袋|包)$/,
          '',
        )
        // 去「…等调味包/等蛋类」这类泛化后缀（保留前半段具体食材）
        .replace(/等[^。；，,]{0,8}$/, '')
        .trim()
    const add = (value, priority) => {
      const text = stripDecorations(value)
        .replace(/^[\s\-—_]+|[\s\-—_°\d]+$/g, '')
        .trim()
      if (!text || seen.has(text) || !isValidIngredientName(text)) return
      seen.add(text)
      candidates.push({ text, priority })
    }
    const addWithParts = (text, priority) => {
      add(text, priority)
      add(text.replace(LEADING_VERBS, ''), priority - 1)
      add(text.replace(LEADING_QUALIFIERS, ''), priority - 1)
      // 去掉「数量/基础量/量/可选」等说明后缀：牛肉量 → 牛肉、葱油酱汁基础量 → 葱油酱汁
      add(text.replace(/(数量|基础量|量|可选)$/, ''), priority - 1)
      for (const part of text.split(/[或/、,，;；]/)) {
        add(part, priority - 2)
        add(part.replace(LEADING_VERBS, ''), priority - 3)
        add(part.replace(LEADING_QUALIFIERS, ''), priority - 3)
        add(part.replace(/(数量|基础量|量|可选)$/, ''), priority - 3)
      }
      for (const part of text.split('的')) {
        add(part, priority - 2)
        add(part.replace(LEADING_VERBS, ''), priority - 3)
      }
    }
    addWithParts(base, 5)
    return candidates.sort((a, b) => a.priority - b.priority).map((item) => item.text)
  }

  // 先分类后查找：种子别名 →（去掉刀工后缀再匹配种子）→ 品类内名称/别名 → 品类内新建
  const CUT_SUFFIXES = [
    '段',
    '丝',
    '末',
    '沫',
    '粒',
    '片',
    '块',
    '丁',
    '条',
    '蓉',
    '碎',
    '瓣',
    '叶',
    '皮',
    '白',
  ]
  const PART_SUFFIX_REGEX =
    /^(葱白|葱叶|葱段|葱花|蒜末|蒜蓉|蒜瓣|姜丝|姜末|姜片|肉末|肉丝|肉片|鱼片|鱼头|鱼骨|虾仁|虾滑|段|丝|末|沫|粒|片|块|丁|条|蓉|碎|瓣|叶|皮|白|大|小|根|子|仁)$/
  /** 名称以种子食材开头、后面是刀工/部位后缀时，归一到该种子食材（大葱葱白 → 大葱） */
  const matchSeedByPrefix = (normalized) => {
    let best = null
    for (const [alias, entry] of seedAliasMap) {
      if (normalized.length <= alias.length || !normalized.startsWith(alias)) continue
      const rest = normalized.slice(alias.length)
      if (!PART_SUFFIX_REGEX.test(rest)) continue
      if (!best || alias.length > best.alias.length) best = { alias, entry }
    }
    return best?.entry || null
  }
  const findSeedEntry = (normalized) => {
    let entry = seedAliasMap.get(normalized)
    if (!entry) {
      for (const suffix of CUT_SUFFIXES) {
        if (!normalized.endsWith(suffix)) continue
        const base = normalized.slice(0, -suffix.length)
        if (base && seedAliasMap.has(base)) {
          entry = seedAliasMap.get(base)
          break
        }
      }
    }
    return entry || matchSeedByPrefix(normalized)
  }

  const resolveName = (rawName) => {
    const normalized = normalizeName(rawName)
    if (resolveMap.has(normalized)) return resolveMap.get(normalized)
    // 先做种子精确匹配（允许 Masala/paprika 这类英文别名，不被通用合法性过滤挡住）
    const directSeed = findSeedEntry(normalized)
    if (directSeed) {
      const result = toResolveResult(directSeed)
      resolveMap.set(normalized, result)
      return result
    }
    const candidates = makeNameCandidates(normalized)
    // Phase A：所有候选先匹配种子（种子人工维护，优先级最高）
    for (const candidate of candidates) {
      const entry = findSeedEntry(candidate)
      if (entry) {
        const result = toResolveResult(entry)
        resolveMap.set(normalized, result)
        return result
      }
    }
    // Phase B：没有种子命中，按优先级取最干净的候选，先分类再在品类内创建
    const chosen = candidates[0]
    if (!chosen) {
      const empty = {
        standardName: '',
        ingredientId: null,
        categoryId: ING_CATEGORY.other.id,
        unitBase: 'g',
      }
      resolveMap.set(normalized, empty)
      return empty
    }
    const categoryId = classifyIngredientCategory(chosen)
    const category = categoryById.get(categoryId) || categoryById.get(ING_CATEGORY.other.id)
    const entry =
      category.byName.get(chosen) ||
      createGeneratedEntry(chosen, category, observations.get(normalized))
    const result = toResolveResult(entry)
    resolveMap.set(normalized, result)
    return result
  }

  for (const normalized of observations.keys()) {
    resolveName(normalized)
  }

  /**
   * 名称解析：原始名 → 标准名 + ingredientId + 品类（供菜谱详情写入）
   * @param {string} rawName 原始食材名
   */
  const resolve = (rawName) => resolveName(rawName)

  const categories = [...categoryById.values()].map(({ key, file, id, name, items }) => ({
    key,
    file,
    id,
    name,
    items,
  }))
  const categoryCounts = Object.fromEntries(
    categories.map((category) => [category.key, category.items.length]),
  )

  return {
    categories,
    resolve,
    stats: {
      seedCount: seed.length,
      generatedCount,
      observedNames: observations.size,
      categoryCounts,
    },
  }
}
