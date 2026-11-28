/**
 * R0 数据底座 · 构建脚本入口
 * 作用：一次性把 HowToCook（Unlicense）与 cook（MIT）的菜谱数据融合成前端可用的本地 JSON，
 *       并下载 cook 已转码的 WebP 配图到 public/images/recipes/。
 * 运行：node scripts/build-catalog.mjs
 * 产物：server/db/data/catalog/index.json、details/*.json、server/db/data/ingredients/*.json、
 *       public/images/recipes/*.webp、脚本缓存报告 scripts/.cache/build-report.json
 * 说明：只依赖 Node 内置模块，零新增依赖；脚本幂等，可重复运行。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  COOK_METHOD_MAP,
  CONDIMENT_KEYWORDS,
  DISH_CATEGORY_BY_DIR,
  LICENSE_INFO,
  PROJECT_METHODS,
} from './lib/constants.mjs'
import { parseAllHowToCook } from './lib/howtocook.mjs'
import {
  buildHowToCookIndex,
  dishCategoryByDir,
  guessDishCategoryForCookOnly,
  inferMethodsFromText,
  loadCookAliases,
  loadCookCsv,
  loadCookFood,
  loadCookShelfLife,
  loadRecipeText,
  mapCookDifficulty,
  mapCookMethods,
  matchHowToCook,
} from './lib/cook.mjs'
import { buildDictionary } from './lib/dictionary.mjs'
import { isPlausibleIngredientName, parseAmount } from './lib/units.mjs'

const SCRIPT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT_ROOT = join(SCRIPT_ROOT, 'server', 'db', 'data', 'catalog')
const DETAIL_ROOT = join(OUTPUT_ROOT, 'details')
const IMAGE_ROOT = join(SCRIPT_ROOT, 'public', 'images', 'recipes')
// R5 数据重构：食材按品类拆到 8 个 JSON 文件（全部食材数据都在这里）
const INGREDIENT_ROOT = join(SCRIPT_ROOT, 'server', 'db', 'data', 'ingredients')
// B 站视频封面映射：由 scripts/fetch_bilibili_covers.py 生成，按菜谱 id 精确对应
const BILIBILI_COVER_MAP_PATH = join(SCRIPT_ROOT, 'scripts', 'data', 'bilibili-covers.json')
// B 站搜索补全映射：由 scripts/fetch_bilibili_recipe_videos.py 生成（缺封面/缺视频的菜谱）
const BILIBILI_SEARCH_BINDINGS_PATH = join(
  SCRIPT_ROOT,
  'scripts',
  'data',
  'bilibili-search-bindings.json',
)
// 既无封面也无视频做法、用户确认从目录移除的菜谱
const RECIPE_EXCLUSIONS_PATH = join(SCRIPT_ROOT, 'scripts', 'data', 'recipe-exclusions.json')
const REPORT_PATH = join(SCRIPT_ROOT, 'scripts', '.cache', 'build-report.json')

// 菜品分类 key → 展示信息（目录映射已含 other）
const DISH_INFO_BY_KEY = new Map(
  Object.values(DISH_CATEGORY_BY_DIR).map((item) => [item.key, item]),
)

// 主料展示时排除的调料关键词（沿用项目常备调料口径）；例外名单是本身为主的食材
const CONDIMENT_FILTER = CONDIMENT_KEYWORDS
const MAIN_INGREDIENT_KEEP = ['洋葱', '蒜苗', '蒜苔', '蒜薹', '油麦菜', '油条', '油豆腐', '鱼豆腐']
// 水与模糊词不作为「主料」展示
const MAIN_INGREDIENT_SKIP = new Set([
  '水',
  '开水',
  '清水',
  '热水',
  '凉水',
  '温水',
  '冰水',
  '凉白开',
  '纯净水',
  '矿泉水',
  '小料',
  '配料',
  '辅料',
  '其他',
  '适量',
  '若干',
])

const warnings = []
const stats = {
  startedAt: new Date().toISOString(),
  cookRows: 0,
  cookVideoRows: 0,
  cookTextRows: 0,
  howToCookRecipes: 0,
  howToCookOnly: 0,
  cookOnly: 0,
  both: 0,
  matchedByTitle: 0,
  unmatchedCookLinks: [],
  excludedCookRows: 0,
  totalRecipes: 0,
  textRecipes: 0,
  videoRecipes: 0,
  stepsRecipes: 0,
  structuredIngredientRecipes: 0,
  ingredientEntries: 0,
  structuredIngredientEntries: 0,
  ingredientDict: { seed: 0, generated: 0, observed: 0, categoryCounts: {} },
  ingredientResolution: { total: 0, resolved: 0, unresolved: 0, unresolvedSamples: [] },
  bilibiliCovers: { mapSize: 0, applied: 0, missingFiles: [] },
  bilibiliSearchBindings: { mapSize: 0, videoApplied: 0, coverApplied: 0, missingFiles: [] },
  excludedRecipes: 0,
  images: {
    planned: 0,
    downloaded: 0,
    skipped: 0,
    failed: [],
    localPlanned: 0,
    localOptimized: 0,
    localSkipped: 0,
    localFailed: [],
  },
  files: {},
  samples: {},
}

/** 读取 Python 脚本生成的 B 站封面映射（文件不存在时不影响构建） */
function loadBilibiliCoverMap() {
  if (!existsSync(BILIBILI_COVER_MAP_PATH)) return new Map()
  try {
    const payload = JSON.parse(readFileSync(BILIBILI_COVER_MAP_PATH, 'utf8').replace(/^\uFEFF/, ''))
    return new Map(Object.entries(payload.items || {}))
  } catch {
    return new Map()
  }
}

/** 读取用户确认移除的菜谱 sourceId（文件不存在时不影响构建） */
function loadExcludedRecipeSourceIds() {
  if (!existsSync(RECIPE_EXCLUSIONS_PATH)) return new Set()
  try {
    const payload = JSON.parse(readFileSync(RECIPE_EXCLUSIONS_PATH, 'utf8').replace(/^\uFEFF/, ''))
    return new Set((payload.items || []).map((item) => item.sourceId).filter(Boolean))
  } catch {
    return new Set()
  }
}

/** 读取 Python 脚本生成的 B 站搜索补全映射（文件不存在时不影响构建） */
function loadBilibiliSearchBindings() {
  if (!existsSync(BILIBILI_SEARCH_BINDINGS_PATH)) return new Map()
  try {
    const payload = JSON.parse(
      readFileSync(BILIBILI_SEARCH_BINDINGS_PATH, 'utf8').replace(/^\uFEFF/, ''),
    )
    return new Map(Object.entries(payload.items || {}))
  } catch {
    return new Map()
  }
}

/** 主流程 */
async function main() {
  ensureDirectory(OUTPUT_ROOT)
  ensureDirectory(DETAIL_ROOT)
  ensureDirectory(IMAGE_ROOT)
  ensureDirectory(INGREDIENT_ROOT)

  // 1. 读取数据源
  const cookRows = loadCookCsv()
  const food = loadCookFood()
  const aliases = loadCookAliases()
  const shelfLife = loadCookShelfLife()
  const recipeText = loadRecipeText()
  stats.cookRows = cookRows.length
  stats.cookVideoRows = cookRows.filter((row) => Boolean(row.bv)).length
  stats.cookTextRows = cookRows.filter((row) => Boolean(row.link)).length

  // 2. 解析 HowToCook（374 篇）
  const htcRecipes = parseAllHowToCook()
  stats.howToCookRecipes = htcRecipes.length
  const htcIndex = buildHowToCookIndex(htcRecipes)
  const htcWarnings = htcRecipes.filter((recipe) => recipe.warnings.length > 0)
  for (const recipe of htcWarnings.slice(0, 20)) {
    warnings.push(`HowToCook 解析告警：${recipe.relPath} → ${recipe.warnings.join('；')}`)
  }

  // 3. 用 cook 的 link 对齐 HowToCook（主键路径，菜名兜底）
  const cookRowByDishKey = new Map()
  const matchedCookIds = new Set()
  for (const row of cookRows) {
    const match = matchHowToCook(row, htcIndex)
    if (match.recipe) {
      cookRowByDishKey.set(match.recipe.dishKey, row)
      matchedCookIds.add(row.id)
      if (match.matchedBy === 'title') {
        stats.matchedByTitle += 1
        warnings.push(`cook 与 HowToCook 按菜名兜底对齐：${row.name} ↔ ${match.recipe.relPath}`)
      }
    } else if (row.link) {
      stats.unmatchedCookLinks.push({ id: row.id, name: row.name, link: row.link })
    }
  }

  // 4. 构建分类食材字典（种子 + 按品类生成；R5 数据重构）
  const dictionary = buildDictionary({
    htcRecipes,
    cookRows,
    shelfLife,
  })
  stats.ingredientDict = {
    seed: dictionary.stats.seedCount,
    generated: dictionary.stats.generatedCount,
    observed: dictionary.stats.observedNames,
    categoryCounts: dictionary.stats.categoryCounts,
  }

  // 5. 下载 cook 已转好的 WebP 配图（208 张，幂等）
  const imageMap = await downloadRecipeImages(recipeText)

  // 5.1 补齐 HowToCook 独有配图：cook 没有收录的 142 篇里，有原图的优先压成本地 JPEG 当封面
  //     （R3 验收：朱雀汤等菜谱的图片此前缺失，只有 emoji）
  const howToCookCoverMap = optimizeHowToCookCovers({
    htcRecipes,
    cookRowByDishKey,
    imageMap,
  })

  // 6. 组装统一目录（HowToCook 374 篇 + 仅 cook 645 条）
  const records = []
  let nextId = 10001
  const sortedHtc = [...htcRecipes].sort((a, b) => a.dishKey.localeCompare(b.dishKey, 'zh-Hans-CN'))
  for (const recipe of sortedHtc) {
    const cookRow = cookRowByDishKey.get(recipe.dishKey) || null
    records.push(
      buildTextRecord({
        recipe,
        cookRow,
        id: nextId,
        imageMap,
        howToCookCoverMap,
        dictionary,
        food,
      }),
    )
    nextId += 1
  }
  const sortedCookRows = [...cookRows].sort((a, b) => a.id - b.id)
  for (const row of sortedCookRows) {
    if (matchedCookIds.has(row.id)) continue
    // 既无图文又无视频的外链行（10 条 GI 外链）不导入
    if (!row.bv) {
      stats.excludedCookRows += 1
      continue
    }
    records.push(buildCookOnlyRecord({ row, id: nextId, dictionary, food, aliases }))
    nextId += 1
  }

  // 6.1 用户确认移除「既无封面也无视频」的菜谱。
  // 注意在 id 分配完成后再过滤，保证其余菜谱 id 与已有计划/清单引用不变。
  const excludedSourceIds = loadExcludedRecipeSourceIds()
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (excludedSourceIds.has(records[index].sourceId)) {
      records.splice(index, 1)
      stats.excludedRecipes += 1
    }
  }

  // 7. 统计与校验
  stats.totalRecipes = records.length
  stats.textRecipes = records.filter((record) => record.hasText).length
  stats.videoRecipes = records.filter((record) => record.hasVideo).length
  stats.both = records.filter((record) => record.hasText && record.hasVideo).length
  stats.howToCookOnly = records.filter((record) => record.hasText && !record.hasVideo).length
  stats.cookOnly = records.filter((record) => record.hasVideo && !record.hasText).length
  stats.stepsRecipes = records.filter((record) => record.steps.length > 0).length
  for (const record of records) {
    stats.ingredientEntries += record.ingredients.length
    const structured = record.ingredients.filter(
      (item) => item.amount !== null && item.unit !== null,
    ).length
    stats.structuredIngredientEntries += structured
    if (structured > 0) stats.structuredIngredientRecipes += 1
  }
  // 7.1 全量食材解析校验：确保菜谱里的每一条食材都落到具体品类/字典条目
  const ingredientRows = records.flatMap((record) => record.ingredients || [])
  const unresolvedRows = ingredientRows.filter((item) => !item.ingredientId)
  stats.ingredientResolution = {
    total: ingredientRows.length,
    resolved: ingredientRows.length - unresolvedRows.length,
    unresolved: unresolvedRows.length,
    unresolvedSamples: [...new Set(unresolvedRows.map((item) => item.name))].slice(0, 50),
  }
  if (unresolvedRows.length > 0) {
    warnings.push(
      `食材解析存在未归类条目 ${unresolvedRows.length} 条：${stats.ingredientResolution.unresolvedSamples.join('、')}`,
    )
  }
  // 解析菜谱详情时可能懒创建食材条目，字典数量必须在记录全部构建完后重新统计
  stats.ingredientDict.categoryCounts = Object.fromEntries(
    dictionary.categories.map((category) => [category.key, category.items.length]),
  )
  stats.ingredientDict.generated = dictionary.categories.reduce(
    (sum, category) => sum + category.items.filter((item) => item.source === 'generated').length,
    0,
  )

  // 7.2 B 站视频封面：只按脚本生成的「菜谱 id → 封面」映射写入，避免 BV 复用导致错配
  const bilibiliCoverMap = loadBilibiliCoverMap()
  stats.bilibiliCovers.mapSize = bilibiliCoverMap.size
  for (const record of records) {
    const coverInfo = bilibiliCoverMap.get(String(record.id))
    if (!coverInfo?.cover || record.cover) continue
    const coverAbsPath = join(SCRIPT_ROOT, 'public', coverInfo.cover.replace(/^\//, ''))
    if (!existsSync(coverAbsPath)) {
      stats.bilibiliCovers.missingFiles.push(coverInfo.cover)
      continue
    }
    record.cover = coverInfo.cover
    if (record.images.length === 0) record.images = [coverInfo.cover]
    stats.bilibiliCovers.applied += 1
  }
  if (stats.bilibiliCovers.missingFiles.length > 0) {
    warnings.push(
      `B 站封面映射文件缺失 ${stats.bilibiliCovers.missingFiles.length} 个：${stats.bilibiliCovers.missingFiles.slice(0, 5).join('、')}`,
    )
  }

  // 7.3 B 站搜索补全：缺视频/缺封面的菜谱按「搜索热度 + 相关性」选最佳视频
  const searchBindings = loadBilibiliSearchBindings()
  stats.bilibiliSearchBindings.mapSize = searchBindings.size
  for (const record of records) {
    const binding = searchBindings.get(String(record.id))
    if (!binding) continue
    // 缺视频时补视频；原本视频不可用时 replaceVideo=true，允许替换
    if (binding.videoBv && (!record.videoBv || binding.replaceVideo)) {
      record.videoBv = binding.videoBv
      record.hasVideo = true
      record.videoTitle = binding.videoTitle || record.videoTitle || ''
      stats.bilibiliSearchBindings.videoApplied += 1
    }
    // 本次补全的菜谱：B 站视频封面优先于原 HowToCook 封面，replaceCover=true 时覆盖
    if (binding.cover && (!record.cover || binding.replaceCover)) {
      const coverAbsPath = join(SCRIPT_ROOT, 'public', binding.cover.replace(/^\//, ''))
      if (!existsSync(coverAbsPath)) {
        stats.bilibiliSearchBindings.missingFiles.push(binding.cover)
        continue
      }
      record.cover = binding.cover
      record.images = [binding.cover]
      stats.bilibiliSearchBindings.coverApplied += 1
    }
    if (Number.isFinite(Number(binding.heatScore))) {
      record.heatScore = Number(binding.heatScore)
    }
  }
  if (stats.bilibiliSearchBindings.missingFiles.length > 0) {
    warnings.push(
      `B 站搜索封面文件缺失 ${stats.bilibiliSearchBindings.missingFiles.length} 个：${stats.bilibiliSearchBindings.missingFiles.slice(0, 5).join('、')}`,
    )
  }

  validateRecords(records, cookRows, stats)

  // 8. 写出产物（食材按品类拆成 8 个 JSON）
  const index = records.map((record) => buildIndexItem(record))
  writeJsonFile(join(OUTPUT_ROOT, 'index.json'), index)
  writeDetails(records)
  for (const category of dictionary.categories) {
    writeJsonFile(join(INGREDIENT_ROOT, category.file), {
      categoryId: category.id,
      categoryName: category.name,
      categoryKey: category.key,
      items: category.items,
    })
  }

  stats.files = {
    index: fileSizeInfo(join(OUTPUT_ROOT, 'index.json')),
    details: directorySizeInfo(DETAIL_ROOT),
    ingredients: directorySizeInfo(INGREDIENT_ROOT),
    images: directorySizeInfo(IMAGE_ROOT),
  }
  stats.samples = {
    textWithVideo: summarizeRecord(records.find((record) => record.hasText && record.hasVideo)),
    textOnly: summarizeRecord(records.find((record) => record.hasText && !record.hasVideo)),
    cookOnly: summarizeRecord(records.find((record) => record.hasVideo && !record.hasText)),
  }
  stats.finishedAt = new Date().toISOString()
  stats.durationMs = Date.now() - new Date(stats.startedAt).getTime()

  ensureDirectory(dirname(REPORT_PATH))
  writeJsonFile(REPORT_PATH, { stats, warnings })
  printSummary(stats, warnings)
}

/** HowToCook 菜谱记录（含 cook 元信息与视频） */
function buildTextRecord({ recipe, cookRow, id, imageMap, howToCookCoverMap, dictionary, food }) {
  const dishCategory = dishCategoryByDir(recipe.categoryDir)
  const cookDifficulty = mapCookDifficulty(cookRow?.difficulty)
  const difficultyStars = recipe.difficultyStars ?? cookDifficulty.stars ?? null
  const difficulty = difficultyStars ? bucketDifficulty(difficultyStars) : cookDifficulty.difficulty
  const mappedMethods = cookRow ? mapCookMethods(cookRow.methods, COOK_METHOD_MAP) : []
  const inferred = inferMethodsFromText(
    `${recipe.title} ${recipe.description} ${dishCategory.name}`,
  )
  const methods = uniqueList([...mappedMethods, ...inferred]).filter((method) =>
    PROJECT_METHODS.includes(method),
  )
  if (methods.length === 0) methods.push('其他')
  const cookImages = cookRow ? imageMap.get(cookRow.id) || [] : []
  // cook 没收录配图时，用 HowToCook 原图压缩出的本地封面兜底（R3 起）
  const localCover = howToCookCoverMap.get(recipe.dishKey) || ''
  const images = cookImages.length > 0 ? cookImages.slice() : localCover ? [localCover] : []
  const ingredients = mergeIngredientsWithCalc({ recipe, dictionary })
  const mainIngredients = pickMainIngredients(ingredients)
  return {
    id,
    title: recipe.title,
    source: 'howtocook',
    sourceId: recipe.relPath,
    description: recipe.description,
    cover: images[0] || '',
    emoji: pickEmoji(ingredients, food, dishCategory.emoji),
    categoryKey: dishCategory.key,
    categoryName: dishCategory.name,
    difficultyStars,
    difficulty,
    kcal: recipe.kcal,
    timeMin: recipe.timeMin,
    baseServings: 1,
    methods,
    method: methods[0],
    tags: uniqueList(cookRow?.tags || []),
    tools: uniqueList([...(cookRow?.tools || []), ...(recipe.tools || [])]),
    mainIngredients,
    ingredients,
    steps: recipe.steps,
    sections: recipe.sections,
    images,
    hasText: true,
    hasVideo: Boolean(cookRow?.bv),
    videoBv: cookRow?.bv || '',
    cookId: cookRow?.id ?? null,
    sourceInfo: cookRow
      ? { howtocook: LICENSE_INFO.howtocook, cook: LICENSE_INFO.cook }
      : { howtocook: LICENSE_INFO.howtocook },
  }
}

/** 仅 cook 有的视频菜谱记录（无正文、无用量） */
function buildCookOnlyRecord({ row, id, dictionary, food, aliases }) {
  const categoryKey = guessDishCategoryForCookOnly(row.stuff, food.groupByName, aliases)
  const dishCategory = DISH_INFO_BY_KEY.get(categoryKey) || DISH_INFO_BY_KEY.get('other')
  const cookDifficulty = mapCookDifficulty(row.difficulty)
  const mappedMethods = mapCookMethods(row.methods, COOK_METHOD_MAP)
  const inferred = inferMethodsFromText(row.name)
  const methods = uniqueList([...mappedMethods, ...inferred]).filter((method) =>
    PROJECT_METHODS.includes(method),
  )
  if (methods.length === 0) methods.push('其他')
  const ingredients = row.stuff.flatMap((name) => {
    const resolved = dictionary.resolve(name)
    // 无法归类的解析残渣（工具/水量/句子）不写进菜谱食材
    if (!resolved.standardName) return []
    return [
      {
        name,
        standardName: resolved.standardName,
        ingredientId: resolved.ingredientId,
        amount: null,
        unit: null,
        amountText: '',
        optional: false,
      },
    ]
  })
  const mainIngredients = pickMainIngredients(ingredients)
  return {
    id,
    title: row.name,
    source: 'cook',
    sourceId: row.id,
    description: row.stuff.length > 0 ? `主料：${row.stuff.join('、')}` : '',
    cover: '',
    emoji: pickEmoji(ingredients, food, dishCategory.emoji),
    categoryKey: dishCategory.key,
    categoryName: dishCategory.name,
    difficultyStars: cookDifficulty.stars,
    difficulty: cookDifficulty.difficulty,
    kcal: null,
    timeMin: null,
    baseServings: 1,
    methods,
    method: methods[0],
    tags: uniqueList(row.tags),
    tools: uniqueList(row.tools),
    mainIngredients,
    ingredients,
    steps: [],
    sections: [],
    images: [],
    hasText: false,
    hasVideo: true,
    videoBv: row.bv,
    cookId: row.id,
    sourceInfo: { cook: LICENSE_INFO.cook },
  }
}

/** 生成列表页用的轻量索引（不包含步骤/分节/工具，减小首屏体积） */
function buildIndexItem(record) {
  return {
    id: record.id,
    title: record.title,
    source: record.source,
    sourceId: record.sourceId,
    cover: record.cover,
    emoji: record.emoji,
    description: truncate(record.description, 60),
    categoryKey: record.categoryKey,
    categoryName: record.categoryName,
    difficultyStars: record.difficultyStars,
    difficulty: record.difficulty,
    kcal: record.kcal,
    timeMin: record.timeMin,
    baseServings: record.baseServings,
    methods: record.methods,
    method: record.method,
    tags: record.tags,
    mainIngredients: record.mainIngredients,
    hasText: record.hasText,
    hasVideo: record.hasVideo,
    videoBv: record.videoBv,
    videoTitle: record.videoTitle || '',
    // B 站搜索补全的综合热度分（播放×0.3 + 点赞×0.5 + 收藏×1.0）
    heatScore: Number.isFinite(Number(record.heatScore)) ? Number(record.heatScore) : null,
    status: 1,
  }
}

/** 详情按菜品分类拆文件，便于前端按需动态 import */
function writeDetails(records) {
  const groups = new Map()
  for (const record of records) {
    if (!groups.has(record.categoryKey)) groups.set(record.categoryKey, {})
    groups.get(record.categoryKey)[String(record.id)] = buildDetailItem(record)
  }
  for (const [key, group] of groups) {
    // 详情按需动态加载：用紧凑 JSON（不缩进），减小传输与仓库体积
    writeJsonFile(join(DETAIL_ROOT, `${key}.json`), group, false)
  }
}

/** 详情对象：索引字段 + 正文/步骤/原料/出处 */
function buildDetailItem(record) {
  return {
    ...buildIndexItem(record),
    description: record.description,
    ingredients: record.ingredients,
    steps: record.steps,
    sections: record.sections,
    images: record.images,
    tools: record.tools,
    cookId: record.cookId,
    sourceInfo: record.sourceInfo,
  }
}

/** 下载 cook 的 HowToCook 配图（幂等：已存在且非空则跳过） */
async function downloadRecipeImages(recipeText) {
  const map = new Map() // cookId → 本地路径数组
  const tasks = []
  for (const [cookId, srcs] of recipeText.imagesByCookId) {
    const localPaths = []
    for (const src of srcs) {
      const basename = src.split('/').pop()
      if (!basename) continue
      const localPath = `/images/recipes/${basename}`
      localPaths.push(localPath)
      tasks.push({ url: `${recipeText.imageBase}${src}`, filePath: join(IMAGE_ROOT, basename) })
    }
    map.set(cookId, localPaths)
  }
  stats.images.planned = tasks.length
  const concurrency = 6
  let cursor = 0
  async function worker() {
    while (cursor < tasks.length) {
      const task = tasks[cursor]
      cursor += 1
      const result = await fetchOneImage(task)
      if (result === 'downloaded') stats.images.downloaded += 1
      else if (result === 'skipped') stats.images.skipped += 1
      else stats.images.failed.push(task.url)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return map
}

/** 下载单张图片，带 2 次重试 */
async function fetchOneImage({ url, filePath }) {
  if (existsSync(filePath) && statSync(filePath).size > 0) return 'skipped'
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length === 0) throw new Error('空文件')
      writeFileSync(filePath, buffer)
      return 'downloaded'
    } catch (error) {
      if (attempt === 2) {
        warnings.push(`图片下载失败：${url}（${error.message}）`)
        return 'failed'
      }
    }
  }
  return 'failed'
}

/**
 * 用 HowToCook 原图补齐 cook 没有收录的配图（R3）：
 * - 只处理「有 Markdown 正文但 cook 没配图」的菜谱（约 67 篇），取第一张本地图片作封面；
 * - 调用 Windows 内置 .NET（System.Drawing）压到 900px 宽 JPEG，避免仓库塞进 100MB 原图；
 * - 幂等：目标文件已存在会跳过；压缩失败则回退 emoji（不阻塞构建）。
 * @param {{ htcRecipes: object[], cookRowByDishKey: Map, imageMap: Map }} input
 * @returns {Map<string, string>} dishKey → 本地封面路径
 */
function optimizeHowToCookCovers({ htcRecipes, cookRowByDishKey, imageMap }) {
  const coverByDishKey = new Map()
  const jobs = []
  const cacheDir = join(SCRIPT_ROOT, 'scripts', '.cache')
  ensureDirectory(cacheDir)
  const jobsFile = join(cacheDir, 'htc-image-jobs.json')

  for (const recipe of htcRecipes) {
    const cookRow = cookRowByDishKey.get(recipe.dishKey)
    const cookImages = cookRow ? imageMap.get(cookRow.id) || [] : []
    if (cookImages.length > 0) continue
    const firstImage = (recipe.images || []).find((src) => !/^https?:/i.test(src))
    if (!firstImage || !recipe.dir) continue
    const srcPath = resolve(recipe.dir, firstImage)
    if (!existsSync(srcPath)) {
      warnings.push(`HowToCook 配图不存在：${recipe.relPath} → ${firstImage}`)
      continue
    }
    const hash = createHash('sha1')
      .update(`${recipe.relPath}|${firstImage}`)
      .digest('hex')
      .slice(0, 12)
    const filename = `htc-${hash}.jpg`
    jobs.push({
      src: srcPath,
      dest: join(IMAGE_ROOT, filename),
      maxWidth: 900,
      dishKey: recipe.dishKey,
    })
    coverByDishKey.set(recipe.dishKey, `/images/recipes/${filename}`)
  }

  stats.images.localPlanned = jobs.length
  if (jobs.length === 0) return coverByDishKey

  writeFileSync(jobsFile, `${JSON.stringify(jobs, null, 2)}\n`, 'utf8')
  const scriptPath = join(SCRIPT_ROOT, 'scripts', 'lib', 'optimize-images.ps1')
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, jobsFile],
    { encoding: 'utf8' },
  )

  if (result.error || result.status !== 0) {
    warnings.push(
      `HowToCook 配图压缩失败（回退 emoji）：${result.error?.message || result.stderr || '未知错误'}`,
    )
    stats.images.localFailed = jobs.map((job) => job.src)
    coverByDishKey.clear()
    return coverByDishKey
  }

  try {
    const lines = String(result.stdout || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const parsed = JSON.parse(lines[lines.length - 1])
    stats.images.localOptimized = Number(parsed.ok) || 0
    stats.images.localSkipped = Number(parsed.skip) || 0
    stats.images.localFailed = parsed.failed || []
  } catch {
    warnings.push('HowToCook 配图压缩结果解析失败（按已生成文件继续）')
  }

  // 压缩失败/文件缺失的封面移除，避免产物指向不存在的图片；
  // 个别特殊编码（如 16bit PNG）无法用 .NET 转码时，直接复制原图兜底（体积通常很小）
  const failedSources = new Set(
    (stats.images.localFailed || []).map((item) => String(item).replace(/^convert-failed:\s*/, '')),
  )
  for (const job of jobs) {
    if (!failedSources.has(job.src)) continue
    try {
      const copyName = `${basename(job.dest, '.jpg')}${extname(job.src)}`
      copyFileSync(job.src, join(IMAGE_ROOT, copyName))
      coverByDishKey.set(job.dishKey, `/images/recipes/${copyName}`)
      stats.images.localFailed = stats.images.localFailed.filter(
        (item) => !String(item).includes(job.src),
      )
    } catch {
      // 复制也失败就保持 emoji 兜底
    }
  }
  for (const [dishKey, publicPath] of coverByDishKey) {
    const filePath = join(SCRIPT_ROOT, 'public', publicPath.replace(/^\//, ''))
    if (!existsSync(filePath)) coverByDishKey.delete(dishKey)
  }
  return coverByDishKey
}

/** 校验产物完整性，异常直接抛出阻止生成错误数据 */
function validateRecords(records, cookRows, stats) {
  const ids = new Set()
  for (const record of records) {
    if (ids.has(record.id)) throw new Error(`id 重复：${record.id}`)
    ids.add(record.id)
    if (record.id <= 40) throw new Error(`id 与本地 40 道菜谱冲突：${record.id}`)
    if (!record.hasText && !record.hasVideo)
      throw new Error(`菜谱既无图文又无视频：${record.title}`)
    if (record.hasText && record.steps.length === 0) {
      warnings.push(`有正文但未解析到步骤：${record.title}`)
    }
    if (record.hasText && !record.ingredients.some((item) => item.name)) {
      warnings.push(`有正文但未解析到原料：${record.title}`)
    }
  }
  const textCount = records.filter((record) => record.hasText).length
  const expectedTextCount = stats.howToCookRecipes - stats.excludedRecipes
  if (textCount !== expectedTextCount) {
    warnings.push(
      `图文菜谱数（${textCount}）与 HowToCook 解析数（${expectedTextCount}，已扣除用户移除 ${stats.excludedRecipes}）不一致`,
    )
  }
  const videoCount = records.filter((record) => record.hasVideo).length
  const expectedVideo =
    cookRows.filter((row) => Boolean(row.bv)).length - stats.unmatchedCookLinks.length
  if (videoCount < expectedVideo - 20) {
    warnings.push(`视频菜谱数（${videoCount}）明显低于 cook 有视频行数（${expectedVideo}）`)
  }
}

/** 从原料中挑主料：排除调料/水/模糊词，取前 5 个 */
function pickMainIngredients(ingredients) {
  const names = ingredients
    .filter(
      (item) => item.name && !MAIN_INGREDIENT_SKIP.has(item.name) && !isCondimentName(item.name),
    )
    .map((item) => item.name)
  return uniqueList(names).slice(0, 5)
}

/** 合并「原料清单」与「计算章节」：以标准化食材名对齐用量，计算里独有的条目也补进来 */
function mergeIngredientsWithCalc({ recipe, dictionary }) {
  const calcBuckets = new Map()
  for (const calc of recipe.calcEntries || []) {
    if (!calc.name) continue
    const resolved = dictionary.resolve(calc.name)
    const standard = resolved.standardName
    if (!standard) continue
    if (!calcBuckets.has(standard)) calcBuckets.set(standard, [])
    calcBuckets.get(standard).push({ ...calc, resolved })
  }

  const used = new Set()
  const ingredients = []
  for (const ingredient of recipe.ingredients) {
    const resolved = dictionary.resolve(ingredient.name)
    const standard = resolved.standardName
    // 解析不到食材（如 100°C / [可选] / 玻璃杯 等解析残渣）直接丢弃，不写进菜谱详情
    if (!standard) continue
    used.add(standard)
    const candidates = calcBuckets.get(standard) || []
    const calc = candidates.find((item) => item.amountText) || candidates[0] || null
    const amountText = (calc?.amountText || ingredient.amountText || '').trim()
    const parsed = amountText ? parseAmount(amountText) : null
    ingredients.push({
      name: ingredient.name,
      standardName: standard,
      ingredientId: resolved.ingredientId,
      amount: parsed?.amount ?? null,
      unit: parsed?.unit ?? null,
      amountText,
      optional: Boolean(ingredient.optional || calc?.optional),
    })
  }

  // 计算里出现、原料没列出的名称（如「里脊肉的用量为 300g」）
  for (const [standard, calcs] of calcBuckets) {
    if (used.has(standard)) continue
    const calc = calcs.find((item) => item.amountText) || calcs[0]
    if (!calc || !calc.name || !standard || !isPlausibleIngredientName(calc.name)) continue
    const parsed = calc.amountText ? parseAmount(calc.amountText) : null
    ingredients.push({
      name: calc.name,
      standardName: standard,
      ingredientId: calc.resolved.ingredientId,
      amount: parsed?.amount ?? null,
      unit: parsed?.unit ?? null,
      amountText: calc.amountText || '',
      optional: Boolean(calc.optional),
    })
  }
  return ingredients
}

/** 判断是否调料名（带例外名单，避免把洋葱/蒜苗当调料过滤掉） */
function isCondimentName(name) {
  if (MAIN_INGREDIENT_KEEP.some((keep) => name === keep)) return false
  return CONDIMENT_FILTER.some((keyword) => name.includes(keyword))
}

/** 取主料对应的 cook emoji（只看第一个主料，取不到用菜品分类 emoji，避免被配料带偏） */
function pickEmoji(ingredients, food, fallback) {
  const first = ingredients.find(
    (item) => item.name && !MAIN_INGREDIENT_SKIP.has(item.name) && !isCondimentName(item.name),
  )
  if (!first) return fallback
  return food.emojiByName.get(first.name) || food.emojiByName.get(first.standardName) || fallback
}

/** 星级 → 项目 difficulty（1–3） */
function bucketDifficulty(stars) {
  if (stars <= 2) return 1
  if (stars === 3) return 2
  return 3
}

/** 去重并保持顺序 */
function uniqueList(list) {
  return [...new Set(list.filter(Boolean))]
}

/** 保留 1 位小数，避免报告出现超长浮点数 */
function round(value) {
  return Math.round(value * 10) / 10
}

/** 截断文本 */
function truncate(text, max) {
  const value = String(text || '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 确保目录存在 */
function ensureDirectory(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

/** 写 JSON（pretty 默认 2 空格缩进 + 末尾换行，便于 diff 与审查；详情用紧凑格式） */
function writeJsonFile(filePath, value, pretty = true) {
  const content = pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value)
  writeFileSync(filePath, content, 'utf8')
}

/** 单文件体积信息（大文件同时记录 gzip 体积，便于首屏预算） */
function fileSizeInfo(filePath) {
  const raw = readFileSync(filePath)
  const gzip = gzipSync(raw).length
  return { bytes: raw.length, kb: round(raw.length / 1024), gzipKb: round(gzip / 1024) }
}

/** 目录体积信息（同时给出 gzip 后总体积） */
function directorySizeInfo(dir) {
  let bytes = 0
  let gzipBytes = 0
  let files = 0
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const filePath = join(dir, entry.name)
      if (entry.isFile()) {
        const raw = readFileSync(filePath)
        bytes += raw.length
        gzipBytes += gzipSync(raw).length
        files += 1
      }
    }
  }
  return {
    bytes,
    kb: round(bytes / 1024),
    mb: round(bytes / 1024 / 1024),
    gzipKb: round(gzipBytes / 1024),
    files,
  }
}

/** 记录摘要（用于报告样本） */
function summarizeRecord(record) {
  if (!record) return null
  return {
    id: record.id,
    title: record.title,
    source: record.source,
    categoryName: record.categoryName,
    hasText: record.hasText,
    hasVideo: record.hasVideo,
    steps: record.steps.length,
    ingredients: record.ingredients.length,
    structuredIngredients: record.ingredients.filter((item) => item.amount !== null).length,
    images: record.images.length,
  }
}

/** 控制台摘要 */
function printSummary(stats, warnings) {
  const lines = [
    '===== R0 数据底座构建完成 =====',
    `cook 行：${stats.cookRows}（有视频 ${stats.cookVideoRows} / 有 HowToCook 链接 ${stats.cookTextRows}）`,
    `HowToCook：${stats.howToCookRecipes} 篇（仅图文 ${stats.howToCookOnly}）`,
    `仅 cook（有视频无正文）：${stats.cookOnly}`,
    `两者都有：${stats.both}`,
    `合并总目录：${stats.totalRecipes} 条（排除无做法外链 ${stats.excludedCookRows} 条，用户移除 ${stats.excludedRecipes} 条）`,
    `原料条目：${stats.ingredientEntries}（结构化用量 ${stats.structuredIngredientEntries}，覆盖 ${stats.structuredIngredientRecipes} 道菜）`,
    `食材字典：种子 ${stats.ingredientDict.seed} 条 + 生成 ${stats.ingredientDict.generated} 条（按品类 JSON 输出）`,
    `食材分类：${Object.entries(stats.ingredientDict.categoryCounts)
      .map(([key, count]) => `${key} ${count}`)
      .join(' / ')}`,
    `食材解析：${stats.ingredientResolution.resolved} / ${stats.ingredientResolution.total} 条已归入品类（未归类 ${stats.ingredientResolution.unresolved}）`,
    `B 站封面：映射 ${stats.bilibiliCovers.mapSize} 条，应用 ${stats.bilibiliCovers.applied} 条${stats.bilibiliCovers.missingFiles.length > 0 ? `，缺失文件 ${stats.bilibiliCovers.missingFiles.length}` : ''}`,
    `B 站搜索补全：映射 ${stats.bilibiliSearchBindings.mapSize} 条，补视频 ${stats.bilibiliSearchBindings.videoApplied} 条、补封面 ${stats.bilibiliSearchBindings.coverApplied} 条`,
    `图片：计划 ${stats.images.planned}，下载 ${stats.images.downloaded}，跳过 ${stats.images.skipped}，失败 ${stats.images.failed.length}`,
    `HowToCook 本地封面：计划 ${stats.images.localPlanned}，生成 ${stats.images.localOptimized}，跳过 ${stats.images.localSkipped}，失败 ${stats.images.localFailed.length}`,
    `产物：index ${stats.files.index.kb} KB（gzip ${stats.files.index.gzipKb} KB）/ details ${stats.files.details.kb} KB（gzip ${stats.files.details.gzipKb} KB，${stats.files.details.files} 个）/ 图片 ${stats.files.images.mb} MB`,
    `耗时：${stats.durationMs} ms`,
  ]
  console.log(lines.join('\n'))
  if (warnings.length > 0) {
    console.log(`\n告警 ${warnings.length} 条（前 15 条）：`)
    for (const item of warnings.slice(0, 15)) console.log(`- ${item}`)
  }
  console.log(`\n报告已写入：${REPORT_PATH}`)
}

main().catch((error) => {
  console.error('构建失败：', error)
  process.exitCode = 1
})
