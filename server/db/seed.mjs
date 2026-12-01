// 数据库种子（R9a）
// 数据来源：R0 数据构建产物（catalog / 8 品类食材）+ 演示数据（账号、家庭设置、历史支出、上周计划、冰箱）。
// 设计：从 server/db/data 的构建产物 JSON 一次性导入 MySQL；脚本幂等（先清空所有表再导入）。
// 运行：pnpm db:seed（需要表已存在）或 pnpm db:reset（drop + create + schema + seed）。
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { DEFAULT_PANTRY } from '../../src/utils/constants.js'
import { addDays, formatDate, getWeekStart } from '../../src/utils/date.js'
import { pool } from './pool.js'
import { withInviteCode } from '../utils/invite.js'
import { hashPassword } from '../utils/password.js'

// 数据目录：server/db/data（R0 构建产物，已提交仓库）
const DATA_DIR = fileURLToPath(new URL('./data/', import.meta.url))

// 保留演示家庭 ID，方便对照 R9b 已存在的业务数据。
const DEMO_FAMILY_ID = 1

// 菜品分类 key → 食材品类 id（与构建期 catalog 数据的分类映射一致）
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

// 演示支出金额（分）：近 7 周，与 Mock 的 EXPENSE_DEMO_AMOUNTS 一致（保证统计页 4/8 周有数据）
const EXPENSE_DEMO_AMOUNTS = [28600, 31250, 25800, 30120, 27400, 29500, 26300]

// 演示上周计划：与 Mock seedLastWeekPlan 一致（按菜名找导入菜谱 id）
const LAST_WEEK_PLAN_ITEMS = [
  { offset: 0, mealType: 'breakfast', title: '小米粥' },
  { offset: 0, mealType: 'dinner', title: '红烧鱼' },
  { offset: 1, mealType: 'lunch', title: '西红柿炒鸡蛋' },
  { offset: 2, mealType: 'dinner', title: '清蒸鲈鱼' },
  { offset: 3, mealType: 'lunch', title: '宫保鸡丁' },
  { offset: 4, mealType: 'dinner', title: '水煮肉片' },
]

// 演示冰箱 13 条（R6 口径：7 个非调味品类，调味类不纳入冰箱）
const PANTRY_SEED = [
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

// 需要清空的数据表（与 schema.sql 对应；FK 校验关闭后可按任意顺序 TRUNCATE）
const ALL_TABLES = [
  'users',
  'family',
  'user_preference',
  'categories',
  'ingredients',
  'recipes',
  'recipe_ingredients',
  'recipe_steps',
  'recipe_sections',
  'meal_plans',
  'meal_plan_items',
  'shopping_lists',
  'shopping_items',
  'shopping_accounts',
  'shopping_account_items',
  'expenses',
  'pantry_items',
]

/**
 * 读取 server/db/data 下的 JSON 文件
 * @param {string} relativePath 相对 data 目录的路径
 * @returns {Promise<any>}
 */
async function readJson(relativePath) {
  const content = await readFile(`${DATA_DIR}${relativePath}`, 'utf8')
  return JSON.parse(content)
}

/**
 * 分批插入数据（避免一次几十万占位符 / SQL 过长）
 * @param {import('mysql2/promise').Pool} connection 数据库连接或连接池
 * @param {string} table 表名
 * @param {string[]} columns 列名
 * @param {any[][]} rows 行数据（数组顺序与 columns 对应）
 * @param {number} [chunkSize] 每批行数
 */
async function insertRows(connection, table, columns, rows, chunkSize = 400) {
  if (rows.length === 0) return
  const rowPlaceholder = `(${columns.map(() => '?').join(', ')})`
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize)
    const placeholders = chunk.map(() => rowPlaceholder).join(', ')
    await connection.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders}`,
      chunk.flat(),
    )
  }
}

/**
 * 用同一条连接重置种子表，连接级外键开关覆盖双向引用的用户与家庭表。
 * @param {import('mysql2/promise').Pool} databasePool 数据库连接池
 */
async function clearSeedTables(databasePool) {
  const connection = await databasePool.getConnection()
  try {
    // 此开关只在重置种子数据时临时关闭。
    await connection.query('SET FOREIGN_KEY_CHECKS = 0')
    for (const table of ALL_TABLES) {
      await connection.query(`TRUNCATE TABLE ${table}`)
    }
  } finally {
    // 丢弃这条关闭了外键检查的连接，后续导入使用默认开启检查的连接。
    connection.destroy()
  }
}

/**
 * 导入全部种子数据
 * @param {import('mysql2/promise').Pool} connection 数据库连接/连接池
 * @returns {Promise<object>} 各表导入行数统计
 */
export async function seedDatabase(connection) {
  const startedAt = Date.now()
  const stats = {}

  // 1. 全量种子命令会清空库中的演示数据。
  await clearSeedTables(connection)

  // 2. 分类字典（截图/查询口径与 Mock 一致：食材 8 / 烹饪方式 9 / 菜品 11）
  const categoryList = await readJson('categories.json')
  await insertRows(
    connection,
    'categories',
    ['id', 'name', 'type', 'sort', '`key`'],
    categoryList.map((item) => [item.id, item.name, item.type, item.sort, item.key ?? null]),
  )
  stats.categories = categoryList.length

  // 3. 食材字典：8 个品类 JSON 合并（710 条，包含 seed/generated 两种来源）
  const ingredientFiles = await readdir(`${DATA_DIR}ingredients`)
  const ingredientRows = []
  const ingredientByName = new Map()
  for (const file of ingredientFiles.filter((name) => name.endsWith('.json'))) {
    const group = await readJson(`ingredients/${file}`)
    for (const item of group.items) {
      const row = {
        id: item.id,
        name: item.name,
        categoryId: item.categoryId,
        unitBase: item.unitBase,
        pricePerUnit: item.pricePerUnit,
        aliases: item.aliases || [],
        shelfLifeDays: item.shelfLifeDays,
        source: item.source || 'generated',
      }
      ingredientByName.set(row.name, row)
      ingredientRows.push(row)
    }
  }
  await insertRows(
    connection,
    'ingredients',
    [
      'id',
      'name',
      'category_id',
      'unit_base',
      'price_per_unit',
      'aliases',
      'shelf_life_days',
      'source',
    ],
    ingredientRows.map((row) => [
      row.id,
      row.name,
      row.categoryId,
      row.unitBase,
      row.pricePerUnit,
      JSON.stringify(row.aliases),
      row.shelfLifeDays,
      row.source,
    ]),
  )
  stats.ingredients = ingredientRows.length

  // 4. 菜谱：catalog index（列表字段）+ details（食材/步骤/文图分节）合并
  const catalogIndex = await readJson('catalog/index.json')
  const detailFiles = await readdir(`${DATA_DIR}catalog/details`)
  const detailById = new Map()
  for (const file of detailFiles.filter((name) => name.endsWith('.json'))) {
    const chunk = await readJson(`catalog/details/${file}`)
    Object.values(chunk).forEach((record) => detailById.set(Number(record.id), record))
  }

  const dishCategoryIdByKey = new Map(
    categoryList.filter((item) => item.type === 'dish').map((item) => [item.key, item.id]),
  )

  const recipeRows = []
  const recipeIngredientRows = []
  const recipeStepRows = []
  const recipeSectionRows = []
  const importedRecipeIdByTitle = new Map()

  catalogIndex.forEach((item) => {
    const detail = detailById.get(Number(item.id)) || {}
    const dishCategoryId = dishCategoryIdByKey.get(item.categoryKey) ?? null
    const categoryId = DISH_TO_ING_CATEGORY_ID[item.categoryKey] ?? 7
    importedRecipeIdByTitle.set(item.title, item.id)

    recipeRows.push([
      item.id,
      item.title,
      item.cover || '',
      item.emoji || '',
      detail.description || item.description || '',
      categoryId,
      dishCategoryId,
      item.method || '',
      item.difficulty || 1,
      item.difficultyStars ?? null,
      (detail.kcal ?? item.kcal) || 0,
      item.kcal ?? null,
      0,
      0,
      0,
      0,
      0,
      item.timeMin || 0,
      item.baseServings || 1,
      item.status ?? 1,
      item.source || 'cook',
      item.sourceId || '',
      JSON.stringify(detail.sourceInfo || null),
      item.videoBv || null,
      item.videoTitle || null,
      item.hasText ? 1 : 0,
      item.hasVideo ? 1 : 0,
      JSON.stringify(item.tags || []),
      JSON.stringify(detail.tools || []),
      JSON.stringify(detail.images || []),
      JSON.stringify(item.mainIngredients || []),
      item.heatScore || 0,
    ])

    // 食材行：保留原始名称/标准名/用量文本（无用量也保留，R9b 采购聚合按需处理）
    ;(detail.ingredients || []).forEach((row, index) => {
      recipeIngredientRows.push([
        item.id,
        row.ingredientId ?? null,
        row.name || '',
        row.standardName || '',
        row.amount ?? null,
        row.unit || '',
        row.amountText || '',
        row.perServings ?? null,
        row.optional ? 1 : 0,
        index,
      ])
    })
    // 步骤行
    ;(detail.steps || []).forEach((step, index) => {
      recipeStepRows.push([
        item.id,
        step.order || index + 1,
        step.content || '',
        step.durationMin || 0,
        step.group || '',
      ])
    })
    // 文图分节：只保留 title + blocks JSON（前端 text 页按 block.type 渲染）
    ;(detail.sections || []).forEach((section, index) => {
      recipeSectionRows.push([
        item.id,
        1,
        section.title || '',
        JSON.stringify(section.blocks || []),
        index,
      ])
    })
  })

  await insertRows(
    connection,
    'recipes',
    [
      'id',
      'title',
      'cover',
      'emoji',
      'description',
      'category_id',
      'dish_category_id',
      'method',
      'difficulty',
      'difficulty_stars',
      'calories',
      'kcal',
      'protein',
      'fat',
      'carb',
      'fiber',
      'sodium',
      'time_min',
      'base_servings',
      'status',
      'source',
      'source_id',
      'source_info',
      'video_bv',
      'video_title',
      'has_text',
      'has_video',
      'tags',
      'tools',
      'images',
      'main_ingredients',
      'heat_score',
    ],
    recipeRows,
  )
  stats.recipes = recipeRows.length

  await insertRows(
    connection,
    'recipe_ingredients',
    [
      'recipe_id',
      'ingredient_id',
      'name',
      'standard_name',
      'amount',
      'unit',
      'amount_text',
      'per_servings',
      'optional',
      'sort',
    ],
    recipeIngredientRows,
  )
  stats.recipeIngredients = recipeIngredientRows.length

  await insertRows(
    connection,
    'recipe_steps',
    ['recipe_id', 'order_no', 'content', 'duration_min', 'group_name'],
    recipeStepRows,
  )
  stats.recipeSteps = recipeStepRows.length

  await insertRows(
    connection,
    'recipe_sections',
    ['recipe_id', 'level', 'title', 'blocks', 'sort'],
    recipeSectionRows,
  )
  stats.recipeSections = recipeSectionRows.length

  // 5. 演示账号（密码只存 scrypt 哈希；明文仅用于登录演示）
  const userList = await readJson('users.json')
  const demoOwner = userList.find((user) => user.username === 'family' && user.role === 'family')
  if (!demoOwner) throw new Error('演示账号种子缺少 family 户主')
  await insertRows(
    connection,
    'users',
    ['id', 'username', 'password_hash', 'nickname', 'avatar', 'role', 'status'],
    userList.map((user) => [
      user.id,
      user.username,
      hashPassword(user.password),
      user.nickname || '',
      user.avatar || '',
      user.role,
      user.status ?? 1,
    ]),
  )
  stats.users = userList.length

  // 6. 家庭设置和常备调料归演示家庭，只有家庭账号关联该家庭。
  await connection.query(
    'INSERT INTO family (id, name, week_budget_fen, owner_user_id) VALUES (?, ?, ?, ?)',
    [DEMO_FAMILY_ID, '我的家庭', 40000, demoOwner.id],
  )
  // 演示账号的邀请码和加入时间遵循普通账号的数据契约。
  await withInviteCode((code) =>
    connection.query(
      'UPDATE users SET family_id = ?, invite_code = ?, joined_at = created_at WHERE id = ?',
      [DEMO_FAMILY_ID, code, demoOwner.id],
    ),
  )
  const preferenceRows = [...new Set(DEFAULT_PANTRY)].map((value) => [
    DEMO_FAMILY_ID,
    'pantry',
    value,
  ])
  await insertRows(connection, 'user_preference', ['family_id', 'type', 'value'], preferenceRows)
  stats.preferences = preferenceRows.length

  // 7. 演示历史支出：近 7 周（不含本周），给统计页趋势图提供数据
  const today = formatDate(new Date())
  const currentWeekStart = getWeekStart(new Date())
  const expenseRows = EXPENSE_DEMO_AMOUNTS.map((amountFen, index) => {
    const weekStart = addDays(currentWeekStart, -(index + 1) * 7)
    return [DEMO_FAMILY_ID, addDays(weekStart, 6), amountFen, null, `采购核算 ${weekStart}`]
  })
  await insertRows(
    connection,
    'expenses',
    ['family_id', 'date', 'amount_fen', 'category_id', 'note'],
    expenseRows,
  )
  stats.expenses = expenseRows.length

  // 8. 演示上周计划（只给上周，保证采购/统计演示数据与 Mock 一致）
  const lastWeekStart = addDays(currentWeekStart, -7)
  const [planResult] = await connection.query(
    'INSERT INTO meal_plans (family_id, week_start, budget_fen) VALUES (?, ?, ?)',
    [DEMO_FAMILY_ID, lastWeekStart, null],
  )
  const planId = planResult.insertId
  const planItemRows = []
  LAST_WEEK_PLAN_ITEMS.forEach((item, index) => {
    const recipeId = importedRecipeIdByTitle.get(item.title)
    if (!recipeId) return
    planItemRows.push([
      planId,
      addDays(lastWeekStart, item.offset),
      item.mealType,
      recipeId,
      2,
      index,
    ])
  })
  await insertRows(
    connection,
    'meal_plan_items',
    ['plan_id', 'date', 'meal_type', 'recipe_id', 'servings', 'sort'],
    planItemRows,
  )
  stats.planItems = planItemRows.length

  // 9. 演示冰箱：购买日=昨天、到期日=今天+N 天（临期数据可直接验收「按临期」视图）
  const pantryRows = []
  PANTRY_SEED.forEach((item) => {
    const ingredient = ingredientByName.get(item.name)
    if (!ingredient) return
    pantryRows.push([
      DEMO_FAMILY_ID,
      ingredient.id,
      ingredient.name,
      ingredient.categoryId,
      item.amount,
      item.unit,
      addDays(today, -1),
      addDays(today, item.expireInDays ?? ingredient.shelfLifeDays ?? 7),
    ])
  })
  await insertRows(
    connection,
    'pantry_items',
    [
      'family_id',
      'ingredient_id',
      'name',
      'category_id',
      'amount',
      'unit',
      'bought_at',
      'expire_at',
    ],
    pantryRows,
  )
  stats.pantryItems = pantryRows.length

  stats.elapsedMs = Date.now() - startedAt
  return stats
}

// 直接运行本文件（pnpm db:seed）：使用连接池执行一次全量种子
const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === new URL(import.meta.url).href
if (isMain) {
  try {
    const stats = await seedDatabase(pool)
    console.log('[seed] 导入完成：', JSON.stringify(stats))
    await pool.end()
    process.exit(0)
  } catch (error) {
    console.error('[seed] 导入失败：', error)
    await pool.end().catch(() => {})
    process.exit(1)
  }
}
