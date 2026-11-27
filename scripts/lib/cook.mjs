/**
 * R0 数据底座 · cook 数据读取与菜谱对齐
 * 输入：F:\cook-refs\cook\packages\data 下的 recipe.csv / food.json / aliases.json /
 *       shelf-life.json / recipe-text.json
 * 输出：cook 菜谱行、食材 emoji 词典、别名、保质期、正文配图映射；以及 link ↔ HowToCook 文件的匹配器。
 */
import { readFileSync } from 'node:fs'
import { COOK_DATA_ROOT, ING_CATEGORY, DISH_CATEGORY_BY_DIR } from './constants.mjs'
import { guessCategoryFromKeywords, splitNames, cleanInline } from './units.mjs'

/** 读取 UTF-8 JSON 文件 */
export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
}

/** 解析 CSV 文本（支持双引号包裹与逗号转义；本项目数据以顿号分隔，仍按标准实现） */
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      inQuotes = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      if (row.some((cell) => cell.trim() !== '')) rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') {
      field += char
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    if (row.some((cell) => cell.trim() !== '')) rows.push(row)
  }
  return rows
}

/** 读取 cook recipe.csv → 菜谱行数组 */
export function loadCookCsv() {
  const rows = parseCsv(
    readFileSync(`${COOK_DATA_ROOT}\\recipe.csv`, 'utf8').replace(/^\uFEFF/, ''),
  )
  const header = rows[0].map((cell) => cell.trim())
  const idx = {
    name: header.indexOf('name'),
    stuff: header.indexOf('stuff'),
    bv: header.indexOf('bv'),
    difficulty: header.indexOf('difficulty'),
    tags: header.indexOf('tags'),
    methods: header.indexOf('methods'),
    tools: header.indexOf('tools'),
    id: header.indexOf('id'),
    link: header.indexOf('link'),
  }
  return rows.slice(1).map((cells) => {
    const value = (key) => (idx[key] >= 0 ? cleanInline(cells[idx[key]] || '') : '')
    return {
      id: Number(value('id')),
      name: value('name'),
      stuff: splitNames(value('stuff')),
      bv: value('bv'),
      difficulty: value('difficulty'),
      tags: splitNames(value('tags')),
      methods: splitNames(value('methods')),
      tools: splitNames(value('tools')),
      link: value('link'),
    }
  })
}

/** 读取 cook 食材词典（含 emoji 与分组） */
export function loadCookFood() {
  const data = readJson(`${COOK_DATA_ROOT}\\food.json`)
  const groupByName = new Map()
  const emojiByName = new Map()
  for (const [group, items] of Object.entries(data)) {
    for (const item of items) {
      if (!item || !item.name) continue
      groupByName.set(item.name, group)
      if (item.emoji) emojiByName.set(item.name, item.emoji)
    }
  }
  return { groupByName, emojiByName }
}

/** 读取 cook 别名表（别名 → 标准名） */
export function loadCookAliases() {
  return readJson(`${COOK_DATA_ROOT}\\aliases.json`)
}

/** 读取 cook 保质期表 */
export function loadCookShelfLife() {
  return readJson(`${COOK_DATA_ROOT}\\shelf-life.json`)
}

/** 读取 cook 的 HowToCook 正文快照，返回配图映射（cook id → 图片 src 列表）与图片基址 */
export function loadRecipeText() {
  const data = readJson(`${COOK_DATA_ROOT}\\recipe-text.json`)
  const imageBase = data.imageBase || ''
  const imagesByCookId = new Map()
  for (const [cookId, recipe] of Object.entries(data.recipes || {})) {
    const images = []
    for (const block of recipe.blocks || []) {
      if (block.type === 'image' && block.src) images.push(block.src)
    }
    if (images.length > 0) imagesByCookId.set(Number(cookId), images)
  }
  return { imageBase, imagesByCookId, source: data.source || null }
}

const HOWTOCOOK_LINK_PREFIX = 'https://github.com/Anduin2017/HowToCook/blob/master/'

/** 把 cook 的 link 列转成 HowToCook 仓库内的菜名 key（如 `vegetable_dish/西红柿炒鸡蛋`） */
export function linkToDishKey(link) {
  if (!link) return null
  if (!link.startsWith(HOWTOCOOK_LINK_PREFIX)) return null
  let rest = link.slice(HOWTOCOOK_LINK_PREFIX.length)
  try {
    rest = decodeURIComponent(rest)
  } catch {
    // 编码异常时保留原样
  }
  rest = rest.replace(/^\/+/, '')
  if (rest.startsWith('dishes/')) rest = rest.slice('dishes/'.length)
  if (!rest.endsWith('.md')) return null
  const segments = rest.slice(0, -3).split('/')
  const last = segments[segments.length - 1]
  const prev = segments[segments.length - 2]
  // 目录名与文件名相同的两级结构折叠成一级
  if (last === prev) return segments.slice(0, -1).join('/')
  return segments.join('/')
}

/**
 * 建立 HowToCook 文件索引，用于 cook link 对齐。
 * 主键 dishKey；兜底 key 为菜名（H1 去掉「的做法」，处理 2 处改名）。
 */
export function buildHowToCookIndex(htcRecipes) {
  const byKey = new Map()
  const byTitle = new Map()
  for (const recipe of htcRecipes) {
    byKey.set(recipe.dishKey, recipe)
    if (!byTitle.has(recipe.title)) byTitle.set(recipe.title, recipe)
  }
  return { byKey, byTitle }
}

/** 用 cook 行匹配 HowToCook 菜谱：先按 link 路径，再按菜名兜底 */
export function matchHowToCook(cookRow, htcIndex) {
  const dishKey = linkToDishKey(cookRow.link)
  if (!dishKey) return { recipe: null, dishKey: null, matchedBy: null }
  const direct = htcIndex.byKey.get(dishKey)
  if (direct) return { recipe: direct, dishKey, matchedBy: 'path' }
  const basename = dishKey.split('/').pop()
  const byTitle = htcIndex.byTitle.get(basename)
  if (byTitle) return { recipe: byTitle, dishKey, matchedBy: 'title' }
  return { recipe: null, dishKey, matchedBy: null }
}

/** 把 cook 的难度三档映射为项目 difficulty（1–3）与展示星级（1–5） */
export function mapCookDifficulty(difficulty) {
  if (difficulty === '简单') return { difficulty: 1, stars: 2 }
  if (difficulty === '普通') return { difficulty: 2, stars: 3 }
  if (difficulty === '困难') return { difficulty: 3, stars: 4 }
  return { difficulty: 2, stars: null }
}

/** 把 cook methods 映射到项目 9 类做法；映射不到归「其他」 */
export function mapCookMethods(methods, methodMap) {
  const mapped = []
  for (const method of methods) {
    const target = methodMap[method] || '其他'
    if (!mapped.includes(target)) mapped.push(target)
  }
  return mapped
}

// 从菜名/简介推断做法（仅用于 HowToCook 独有或 cook 未填 methods 的情况）
const METHOD_TEXT_RULES = [
  { method: '主食', regex: /饭|面|粥|饼|包|饺|馒头|粉|糕|吐司|披萨|意面/ },
  { method: '汤羹', regex: /汤|羹|煲|炖盅/ },
  { method: '炸煎', regex: /炸|煎|烙/ },
  { method: '烤', regex: /烤|烘|焗/ },
  { method: '蒸', regex: /蒸/ },
  { method: '凉拌', regex: /拌/ },
  { method: '炖煮', regex: /炖|焖|烧|卤|煮|汆|灼/ },
  { method: '炒', regex: /炒/ },
]

/** 从文本推断做法列表（按规则顺序，最多 2 个） */
export function inferMethodsFromText(text) {
  const result = []
  for (const rule of METHOD_TEXT_RULES) {
    if (rule.regex.test(text) && !result.includes(rule.method)) result.push(rule.method)
    if (result.length >= 2) break
  }
  return result
}

/** 推断 cook 独有菜谱的菜品分类（主料分组 → 菜品分类） */
export function guessDishCategoryForCookOnly(stuffNames, foodGroups, aliases) {
  const counts = { meat: 0, vegetable: 0, staple: 0, aquatic: 0, other: 0 }
  for (const name of stuffNames) {
    const standard = aliases[name] || name
    const group = foodGroups.get(standard) || foodGroups.get(name)
    let categoryKey = null
    if (group === 'meat') categoryKey = 'meat'
    else if (group === 'vegetable') categoryKey = 'vegetable'
    else if (group === 'staple') categoryKey = 'staple'
    else if (group === 'tools') continue
    else {
      const guessed = guessCategoryFromKeywords(name)
      if (guessed === ING_CATEGORY.meat.id) categoryKey = 'meat'
      else if (guessed === ING_CATEGORY.aquatic.id) categoryKey = 'aquatic'
      else if (guessed === ING_CATEGORY.staple.id) categoryKey = 'staple'
      else if (guessed === ING_CATEGORY.vegetable.id || guessed === ING_CATEGORY.fruit.id)
        categoryKey = 'vegetable'
    }
    if (categoryKey) counts[categoryKey] += 1
  }
  if (counts.meat > 0) return 'meat'
  if (counts.aquatic > 0) return 'aquatic'
  if (counts.staple > 0 && counts.staple >= counts.vegetable) return 'staple'
  if (counts.vegetable > 0) return 'vegetable'
  return 'other'
}

/** 根据 HowToCook 目录名拿菜品分类 */
export function dishCategoryByDir(dir) {
  return DISH_CATEGORY_BY_DIR[dir] || DISH_CATEGORY_BY_DIR.other
}
