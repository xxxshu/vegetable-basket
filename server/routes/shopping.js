// 采购清单 / 核算清单接口（R9b）
// 流程：计划 → 自动生成采购清单（按计划指纹）→ 改分量/手动加 → 确认锁定 → 生成核算草稿 → 录入实付 → 确认核算写支出
// 聚合口径：直接复用前端同款纯函数 src/utils/aggregate.js，保证「前后端双算」结果一致。
import { Router } from 'express'

import { aggregateShoppingList } from '../../src/utils/aggregate.js'
import { formatDate, getWeekStart } from '../../src/utils/date.js'
import { canMerge, normalize, toDisplay } from '../../src/utils/unit.js'
import { withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import {
  UNMERGEABLE_GROUP_NAME,
  buildPlanSignature,
  buildShoppingInput,
} from '../utils/business.js'
import { badRequest, notFound } from '../utils/errors.js'
import { parseJson } from '../utils/mappers.js'

const router = Router()

// 家庭范围取自认证中间件查到的当前用户，管理员保留平台菜谱与字典入口。
router.use(authenticate, requireFamily)

/**
 * 同一家庭的采购和核算写入先锁定家庭行，即使本周还没有清单也有统一的加锁入口。
 * @param {import('mysql2/promise').PoolConnection} conn 当前事务连接
 * @param {number} familyId 认证后的家庭 id
 * @returns {Promise<void>}
 */
async function lockFamily(conn, familyId) {
  // 锁持有至事务结束，避免同时建单、修改已确认清单或重复写支出。
  const [rows] = await conn.query('SELECT id FROM family WHERE id = ? FOR UPDATE', [familyId])
  if (!rows.length) throw notFound('家庭不存在')
}
/**
 * 计算一条采购项金额（分）：g/ml 的单价是每 1000 单位价格，计数单位按每个价格
 * @param {object} ingredient 食材行（price_per_unit/unit_base）
 * @param {number} amount 基准单位数量
 * @param {string} unit 基准单位
 * @returns {number}
 */
function calcItemPriceFen(ingredient, amount, unit) {
  const price = Number(ingredient?.price_per_unit) || 0
  if (unit === 'g' || unit === 'ml') return Math.round((price * amount) / 1000)
  return Math.round(price * amount)
}

/**
 * 读取食材品类 id → 名称映射
 * @param {import('mysql2/promise').PoolConnection} conn 当前事务连接
 * @returns {Promise<Map<number, string>>}
 */
async function getCategoryNameMap(conn) {
  const [rows] = await conn.query("SELECT id, name FROM categories WHERE type = 'ingredient'")
  return new Map(rows.map((row) => [Number(row.id), row.name]))
}

/**
 * 按 id 读取食材行（采购/核算手动添加与改价会用到）
 * @param {import('mysql2/promise').PoolConnection} conn 当前事务连接
 * @param {number} ingredientId 食材 id
 * @returns {Promise<object|null>}
 */
async function getIngredientById(conn, ingredientId) {
  const [rows] = await conn.query('SELECT * FROM ingredients WHERE id = ? LIMIT 1', [ingredientId])
  return rows[0] || null
}

/**
 * 采购清单项行 → 前端字段
 * @param {object} row shopping_items 行
 * @returns {object}
 */
function toShoppingItemResponse(row) {
  const isUnknown = Boolean(row.is_unknown_amount)
  const amount = Number(row.amount) || 0
  const unit = row.unit || ''
  return {
    id: Number(row.id),
    // key 与聚合纯函数的 key 口径一致，前端仅用作稳定标识
    key: isUnknown ? `unknown-${row.id}` : `${row.ingredient_id ?? 'x'}__${unit}`,
    ingredientId: row.ingredient_id === null ? null : Number(row.ingredient_id),
    name: row.name,
    amount,
    unit,
    display: isUnknown ? '按需购买' : toDisplay(amount, unit),
    priceFen: Number(row.price_fen) || 0,
    source: row.source || '',
    note: row.note || '',
    isUnknownAmount: isUnknown,
    sources: parseJson(row.sources, []),
  }
}

/**
 * 组装采购清单响应（groups / unmergeableGroup / summary）
 * @param {object} list shopping_lists 行
 * @param {object[]} itemRows shopping_items 行
 * @param {Map<number,string>} categoryNameMap 品类 id→名称
 * @returns {object}
 */
function buildPurchaseListResponse(list, itemRows, categoryNameMap) {
  const groupMap = new Map()
  const unmergeableItems = []
  let estAmountFen = 0

  itemRows.forEach((row) => {
    const item = toShoppingItemResponse(row)
    estAmountFen += item.priceFen
    // category_id 为空 = 未提供用量（按需购买）组；其余按品类归组
    if (row.category_id === null) {
      unmergeableItems.push(item)
      return
    }
    const categoryId = Number(row.category_id)
    if (!groupMap.has(categoryId)) {
      groupMap.set(categoryId, {
        categoryId,
        categoryName: categoryNameMap.get(categoryId) || '其他',
        items: [],
      })
    }
    groupMap.get(categoryId).items.push(item)
  })

  // 组内数量降序（同数量按名称）；分组按品类 id 升序（与聚合纯函数一致）
  const groups = [...groupMap.values()].sort((a, b) => a.categoryId - b.categoryId)
  groups.forEach((group) => {
    group.items.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
  })
  unmergeableItems.sort((a, b) => a.name.localeCompare(b.name))

  return {
    id: Number(list.id),
    familyId: Number(list.family_id),
    weekStart: list.week_start,
    status: list.status,
    planSignature: list.plan_signature || '',
    createdAt: String(list.created_at || '').slice(0, 10),
    confirmedAt: list.confirmed_at ? String(list.confirmed_at).slice(0, 10) : null,
    groups,
    unmergeableGroup: { categoryName: UNMERGEABLE_GROUP_NAME, items: unmergeableItems },
    summary: {
      itemCount: itemRows.length,
      groupCount: groups.length,
      recipeCount: Number(list.recipe_count) || 0,
      estAmountFen,
    },
  }
}

/**
 * 读取本家庭某周采购清单完整响应（未生成返回 null）
 * @param {import('mysql2/promise').PoolConnection} conn 当前事务连接
 * @param {number} familyId 认证后的家庭 id
 * @param {string} weekStart 周一日期
 * @returns {Promise<object|null>}
 */
async function loadPurchaseList(conn, familyId, weekStart) {
  // 同一连接读取主记录和明细，返回同一时点的清单状态。
  const [listRows] = await conn.query(
    'SELECT * FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
    [familyId, weekStart],
  )
  const list = listRows[0]
  if (!list) return null

  // 明细来自已按家庭确认的父清单。
  const [itemRows] = await conn.query(
    'SELECT * FROM shopping_items WHERE list_id = ? ORDER BY category_id, sort, id',
    [list.id],
  )
  return buildPurchaseListResponse(list, itemRows, await getCategoryNameMap(conn))
}

/**
 * 批量插入采购清单项
 * @param {import('mysql2/promise').PoolConnection} conn 事务连接
 * @param {number} listId 已确认归属的清单 id
 * @param {any[][]} rows 行数据
 */
async function insertShoppingItemRows(conn, listId, rows) {
  const columns = [
    'list_id',
    'ingredient_id',
    'name',
    'amount',
    'unit',
    'category_id',
    'price_fen',
    'source',
    'note',
    'is_unknown_amount',
    'sources',
    'sort',
  ]
  const chunkSize = 300
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize)
    const placeholder = `(${columns.map(() => '?').join(', ')})`
    const sql = `INSERT INTO shopping_items (${columns.join(', ')}) VALUES ${chunk
      .map(() => placeholder)
      .join(', ')}`
    await conn.query(sql, chunk.flat())
  }
}

/**
 * 生成 / 重新生成某周采购清单（已确认清单拒绝重新生成）
 * body: { weekStart }
 */
router.post('/generate', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const weekStart = String(req.body?.weekStart || getWeekStart(new Date()))
    const list = await withTransaction(async (conn) => {
      // 先锁本家庭，再读取同一家庭的计划与清单，重建和确认不会交错。
      await lockFamily(conn, familyId)
      const input = await buildShoppingInput(familyId, weekStart, conn)
      if (input.weekItems.length === 0) throw badRequest('本周还没有排餐，无法生成采购清单')

      const [existingRows] = await conn.query(
        'SELECT * FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const existing = existingRows[0]
      if (existing && existing.status !== 'draft') {
        throw badRequest('采购清单已确认，不能重新生成')
      }

      // 沿用聚合纯函数，计划和偏好均来自认证家庭。
      const aggregation = aggregateShoppingList(input)
      const planSignature = buildPlanSignature(input.weekItems)
      let listId
      if (existing) {
        // 父清单已按家庭和周定位，可以在事务内替换其全部明细。
        listId = existing.id
        await conn.query('DELETE FROM shopping_items WHERE list_id = ?', [listId])
        await conn.query(
          'UPDATE shopping_lists SET status = ?, plan_signature = ?, recipe_count = ?, confirmed_at = NULL WHERE id = ? AND family_id = ?',
          ['draft', planSignature, aggregation.summary.recipeCount, listId, familyId],
        )
      } else {
        const [result] = await conn.query(
          `INSERT INTO shopping_lists (family_id, week_start, status, plan_signature, recipe_count)
           VALUES (?, ?, 'draft', ?, ?)`,
          [familyId, weekStart, planSignature, aggregation.summary.recipeCount],
        )
        listId = result.insertId
      }

      // 分类组条目 + 未提供用量组条目统一落库；未提供用量组 category_id 记 NULL
      const rows = []
      let sort = 0
      aggregation.groups.forEach((group) => {
        group.items.forEach((item) => {
          rows.push([
            listId,
            item.ingredientId ?? null,
            item.name,
            item.amount ?? 0,
            item.unit || '',
            group.categoryId,
            item.priceFen || 0,
            'plan',
            item.note || '',
            item.isUnknownAmount ? 1 : 0,
            JSON.stringify(item.sources || []),
            sort,
          ])
          sort += 1
        })
      })
      aggregation.unmergeableGroup.items.forEach((item) => {
        rows.push([
          listId,
          item.ingredientId ?? null,
          item.name,
          item.amount ?? 0,
          item.unit || '',
          null,
          item.priceFen || 0,
          'plan',
          item.note || '',
          1,
          JSON.stringify(item.sources || []),
          sort,
        ])
        sort += 1
      })
      await insertShoppingItemRows(conn, listId, rows)
      return loadPurchaseList(conn, familyId, weekStart)
    })
    sendOk(res, list)
  } catch (error) {
    next(error)
  }
})

/** 查询某周采购清单（未生成返回 null） */
router.get('/', async (req, res, next) => {
  try {
    const weekStart = String(req.query.weekStart || getWeekStart(new Date()))
    const { familyId } = req.user
    const list = await withTransaction((conn) => loadPurchaseList(conn, familyId, weekStart))
    sendOk(res, list)
  } catch (error) {
    next(error)
  }
})

/**
 * 读取按 ID 指定的采购项，同时校验父清单属于当前家庭。
 * @param {import('mysql2/promise').PoolConnection} conn 持有家庭锁的事务连接
 * @param {number} familyId 认证后的家庭 id
 * @param {number} id 采购项 id
 * @returns {Promise<object>} 含父清单状态和周起始日的明细
 */
async function getPurchaseItem(conn, familyId, id) {
  // 只返回已通过父记录归属校验的明细，其他家庭的 ID 走相同的 404。
  const [rows] = await conn.query(
    `SELECT si.*, sl.status AS list_status, sl.week_start
     FROM shopping_items si
     JOIN shopping_lists sl ON sl.id = si.list_id
     WHERE si.id = ? AND sl.family_id = ? LIMIT 1`,
    [id, familyId],
  )
  if (!rows[0]) throw notFound('采购项不存在')
  return rows[0]
}

/**
 * 修改采购清单项分量（草稿才可改；金额/展示随分量重算）
 * body: { amount }
 */
router.patch('/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 归属查询、草稿检查和数量修改在同一个家庭锁内完成。
      await lockFamily(conn, familyId)
      const item = await getPurchaseItem(conn, familyId, id)
      if (item.list_status !== 'draft') throw badRequest('采购清单已确认，不能修改')

      // 采购按正数量修改，能够换算的食材沿用原单价口径。
      const amount = Math.round(Number(req.body?.amount))
      if (!(amount > 0)) throw badRequest('分量必须大于 0')

      let priceFen = Number(item.price_fen) || 0
      if (!item.is_unknown_amount && item.ingredient_id) {
        const ingredient = await getIngredientById(conn, Number(item.ingredient_id))
        if (ingredient) priceFen = calcItemPriceFen(ingredient, amount, item.unit)
      }
      await conn.query(
        'UPDATE shopping_items SET amount = ?, price_fen = ? WHERE id = ? AND list_id = ?',
        [amount, priceFen, item.id, item.list_id],
      )
      return toShoppingItemResponse(await getPurchaseItem(conn, familyId, id))
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/**
 * 手动添加采购项（草稿才可加；同食材同单位合并）
 * body: { weekStart, ingredientId, amount, unit, note? }
 */
router.post('/items', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const body = req.body || {}
    const weekStart = String(body.weekStart || getWeekStart(new Date()))
    const response = await withTransaction(async (conn) => {
      // 先确认食材和单位可用，避免无效的录入创建空清单。
      await lockFamily(conn, familyId)
      const ingredient = await getIngredientById(conn, Number(body.ingredientId))
      if (!ingredient) throw badRequest('食材不存在')
      const amount = Math.round(Number(body.amount))
      if (!(amount > 0)) throw badRequest('分量必须大于 0')
      const unit = String(body.unit || ingredient.unit_base)
      if (!canMerge(unit, ingredient.unit_base)) throw badRequest('单位与食材基准单位不可换算')
      const normalized = normalize(amount, unit)

      // 只读取本家庭的清单。首次手动添加与新建草稿一起提交。
      const [listRows] = await conn.query(
        'SELECT id, status FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const list = listRows[0]
      let listId = list?.id
      if (list && list.status !== 'draft') throw badRequest('采购清单已确认，不能修改')
      if (!listId) {
        const [result] = await conn.query(
          `INSERT INTO shopping_lists (family_id, week_start, status, plan_signature, recipe_count)
           VALUES (?, ?, 'draft', '', 0)`,
          [familyId, weekStart],
        )
        listId = result.insertId
      }

      // 同食材、同基准单位的可计量行累加，按需购买行继续单独展示。
      const priceFen = calcItemPriceFen(ingredient, normalized.amount, normalized.unit)
      const [existingRows] = await conn.query(
        `SELECT * FROM shopping_items
         WHERE list_id = ? AND ingredient_id = ? AND unit = ? AND category_id IS NOT NULL LIMIT 1`,
        [listId, ingredient.id, normalized.unit],
      )
      const existing = existingRows[0]
      if (existing) {
        await conn.query(
          'UPDATE shopping_items SET amount = ?, price_fen = ?, source = ? WHERE id = ? AND list_id = ?',
          [
            Number(existing.amount) + normalized.amount,
            Number(existing.price_fen) + priceFen,
            'manual',
            existing.id,
            listId,
          ],
        )
      } else {
        await conn.query(
          `INSERT INTO shopping_items
            (list_id, ingredient_id, name, amount, unit, category_id, price_fen, source, note, is_unknown_amount, sources, sort)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, 0, ?, 0)`,
          [
            listId,
            ingredient.id,
            ingredient.name,
            normalized.amount,
            normalized.unit,
            ingredient.category_id,
            priceFen,
            String(body.note || ''),
            JSON.stringify([]),
          ],
        )
      }
      return loadPurchaseList(conn, familyId, weekStart)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/** 删除采购项（草稿才可删） */
router.delete('/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 删除前联查父清单。家庭锁保护草稿状态直到汇总读取完成。
      await lockFamily(conn, familyId)
      const item = await getPurchaseItem(conn, familyId, id)
      if (item.list_status !== 'draft') throw badRequest('采购清单已确认，不能删除')
      await conn.query('DELETE FROM shopping_items WHERE id = ? AND list_id = ?', [
        item.id,
        item.list_id,
      ])
      const list = await loadPurchaseList(conn, familyId, item.week_start)
      return { id, summary: list.summary }
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/** 确认采购清单：置 confirmed 并锁定（空清单不能确认） */
router.post('/:id/confirm', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 同一家庭的清单确认与明细增删串行执行，避免空清单被同时确认。
      await lockFamily(conn, familyId)
      const [rows] = await conn.query(
        'SELECT * FROM shopping_lists WHERE id = ? AND family_id = ? LIMIT 1',
        [id, familyId],
      )
      const list = rows[0]
      if (!list) throw notFound('采购清单不存在')
      if (list.status !== 'draft') throw badRequest('该采购清单已确认')

      // 子行来自已确认归属的清单，确认日期随锁定状态一起写入。
      const [countRows] = await conn.query(
        'SELECT COUNT(*) AS total FROM shopping_items WHERE list_id = ?',
        [list.id],
      )
      if (!Number(countRows[0].total)) throw badRequest('采购清单为空，不能确认')
      await conn.query(
        'UPDATE shopping_lists SET status = ?, confirmed_at = ? WHERE id = ? AND family_id = ?',
        ['confirmed', formatDate(new Date()), list.id, familyId],
      )
      return loadPurchaseList(conn, familyId, list.week_start)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

// ================= 核算清单 =================

/**
 * 核算项行 → 前端字段
 * @param {object} row shopping_account_items 行
 * @returns {object}
 */
function toAccountItemResponse(row) {
  const amount = Number(row.amount) || 0
  const unit = row.unit || ''
  const isUnknown = !unit || amount === 0
  return {
    id: Number(row.id),
    ingredientId: row.ingredient_id === null ? null : Number(row.ingredient_id),
    name: row.name,
    amount,
    unit,
    display: isUnknown ? '按需购买' : toDisplay(amount, unit),
    priceFen: Number(row.price_fen) || 0,
    note: row.note || '',
    sources: parseJson(row.sources, []),
  }
}

/**
 * 读取本家庭某周核算清单完整响应（未生成返回 null）
 * @param {import('mysql2/promise').PoolConnection} conn 当前事务连接
 * @param {number} familyId 认证后的家庭 id
 * @param {string} weekStart 周一日期
 * @returns {Promise<object|null>}
 */
async function loadAccount(conn, familyId, weekStart) {
  // 先确认本周核算属于当前家庭，再按父记录读取明细。
  const [rows] = await conn.query(
    'SELECT * FROM shopping_accounts WHERE family_id = ? AND week_start = ? LIMIT 1',
    [familyId, weekStart],
  )
  const account = rows[0]
  if (!account) return null
  const [itemRows] = await conn.query(
    'SELECT * FROM shopping_account_items WHERE account_id = ? ORDER BY sort, id',
    [account.id],
  )
  const items = itemRows.map(toAccountItemResponse)
  return {
    id: Number(account.id),
    familyId: Number(account.family_id),
    weekStart: account.week_start,
    status: account.status,
    createdAt: String(account.created_at || '').slice(0, 10),
    confirmedAt: account.confirmed_at ? String(account.confirmed_at).slice(0, 10) : null,
    items,
    summary: {
      itemCount: items.length,
      actualAmountFen: items.reduce((sum, item) => sum + item.priceFen, 0),
    },
  }
}

/** 查询本家庭某周核算清单（未生成返回 null） */
router.get('/account', async (req, res, next) => {
  try {
    // 主记录和明细用同一个事务快照读取。
    const { familyId } = req.user
    const weekStart = String(req.query.weekStart || getWeekStart(new Date()))
    const account = await withTransaction((conn) => loadAccount(conn, familyId, weekStart))
    sendOk(res, account)
  } catch (error) {
    next(error)
  }
})

/**
 * 从已确认采购清单生成核算草稿（已存在则直接返回）
 * body: { weekStart }
 */
router.post('/account', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const weekStart = String(req.body?.weekStart || getWeekStart(new Date()))
    const response = await withTransaction(async (conn) => {
      // 只从本家庭已确认的采购清单复制条目。重复请求共享同一份核算单。
      await lockFamily(conn, familyId)
      const [shoppingRows] = await conn.query(
        'SELECT id, status FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const list = shoppingRows[0]
      if (!list) throw badRequest('请先生成采购清单')
      if (list.status !== 'confirmed') throw badRequest('请先确认采购清单，再开始核算')

      const existing = await loadAccount(conn, familyId, weekStart)
      if (existing) return existing

      // 读取已确认归属的明细，再复制至同一家庭的核算单。
      const [itemRows] = await conn.query(
        'SELECT * FROM shopping_items WHERE list_id = ? ORDER BY category_id, sort, id',
        [list.id],
      )
      const [result] = await conn.query(
        `INSERT INTO shopping_accounts (family_id, week_start, status, summary)
         VALUES (?, ?, 'draft', NULL)`,
        [familyId, weekStart],
      )
      const accountId = result.insertId
      let sort = 0
      for (const item of itemRows) {
        const isUnknown = Boolean(item.is_unknown_amount)
        await conn.query(
          `INSERT INTO shopping_account_items
            (account_id, ingredient_id, name, amount, unit, category_id, price_fen, note, sources, sort)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            accountId,
            item.ingredient_id,
            item.name,
            isUnknown ? 0 : Number(item.amount),
            item.unit || '',
            item.category_id,
            Number(item.price_fen) || 0,
            isUnknown ? '按需购买' : item.note || '',
            // JSON 列读出来可能已被 mysql2 解析成数组，写回前统一序列化。
            JSON.stringify(parseJson(item.sources, [])),
            sort,
          ],
        )
        sort += 1
      }
      return loadAccount(conn, familyId, weekStart)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/**
 * 读取按 ID 指定的核算项，同时校验父核算单属于当前家庭。
 * @param {import('mysql2/promise').PoolConnection} conn 持有家庭锁的事务连接
 * @param {number} familyId 认证后的家庭 id
 * @param {number} id 核算项 id
 * @returns {Promise<object>} 含核算状态和周起始日的明细
 */
async function getAccountItem(conn, familyId, id) {
  // 明细自身没有 family_id，通过父记录确定是否可以访问。
  const [rows] = await conn.query(
    `SELECT sai.*, sa.status AS account_status, sa.week_start
     FROM shopping_account_items sai
     JOIN shopping_accounts sa ON sa.id = sai.account_id
     WHERE sai.id = ? AND sa.family_id = ? LIMIT 1`,
    [id, familyId],
  )
  if (!rows[0]) throw notFound('核算项不存在')
  return rows[0]
}

/**
 * 修改核算项分量 / 金额（草稿才可改）
 * body: { amount?, priceFen? }
 */
router.patch('/account/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 归属、状态和改价使用同一事务，确认核算后就不能再改金额。
      await lockFamily(conn, familyId)
      const item = await getAccountItem(conn, familyId, id)
      if (item.account_status !== 'draft') throw badRequest('核算已确认，不能继续修改')

      // 保留部分更新，只写入调用方提交的合法数量或金额。
      const updates = []
      const params = []
      if (req.body?.amount !== undefined) {
        const amount = Math.round(Number(req.body.amount))
        if (!(amount >= 0)) throw badRequest('分量不能为负数')
        updates.push('amount = ?')
        params.push(amount)
      }
      if (req.body?.priceFen !== undefined) {
        const priceFen = Math.round(Number(req.body.priceFen))
        if (!(priceFen >= 0)) throw badRequest('金额不能为负数')
        updates.push('price_fen = ?')
        params.push(priceFen)
      }
      if (updates.length) {
        await conn.query(
          `UPDATE shopping_account_items SET ${updates.join(', ')} WHERE id = ? AND account_id = ?`,
          [...params, item.id, item.account_id],
        )
        return toAccountItemResponse(await getAccountItem(conn, familyId, id))
      }
      return toAccountItemResponse(item)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/**
 * 手动添加核算项（草稿才可加；同食材同单位合并）
 * body: { weekStart, ingredientId, amount, unit, priceFen?, note? }
 */
router.post('/account/items', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const body = req.body || {}
    const weekStart = String(body.weekStart || getWeekStart(new Date()))
    const response = await withTransaction(async (conn) => {
      // 在本家庭的核算单仍处于草稿时添加实付明细。
      await lockFamily(conn, familyId)
      const [accountRows] = await conn.query(
        'SELECT id, status FROM shopping_accounts WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const account = accountRows[0]
      if (!account) throw notFound('核算清单不存在，请先确认采购清单')
      if (account.status !== 'draft') throw badRequest('核算已确认，不能继续修改')

      // 沿用采购的单位换算，核算金额可由用户覆盖。
      const ingredient = await getIngredientById(conn, Number(body.ingredientId))
      if (!ingredient) throw badRequest('食材不存在')
      const amount = Math.round(Number(body.amount))
      if (!(amount > 0)) throw badRequest('分量必须大于 0')
      const unit = String(body.unit || ingredient.unit_base)
      if (!canMerge(unit, ingredient.unit_base)) throw badRequest('单位与食材基准单位不可换算')
      const normalized = normalize(amount, unit)
      const priceFen =
        body.priceFen === undefined
          ? calcItemPriceFen(ingredient, normalized.amount, normalized.unit)
          : Math.max(0, Math.round(Number(body.priceFen)))

      // 只合并当前核算单的同种食材和基准单位。
      const [existingRows] = await conn.query(
        'SELECT * FROM shopping_account_items WHERE account_id = ? AND ingredient_id = ? AND unit = ? LIMIT 1',
        [account.id, ingredient.id, normalized.unit],
      )
      const existing = existingRows[0]
      if (existing) {
        await conn.query(
          'UPDATE shopping_account_items SET amount = ?, price_fen = ? WHERE id = ? AND account_id = ?',
          [
            Number(existing.amount) + normalized.amount,
            Number(existing.price_fen) + priceFen,
            existing.id,
            account.id,
          ],
        )
      } else {
        await conn.query(
          `INSERT INTO shopping_account_items
            (account_id, ingredient_id, name, amount, unit, category_id, price_fen, note, sources, sort)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          [
            account.id,
            ingredient.id,
            ingredient.name,
            normalized.amount,
            normalized.unit,
            ingredient.category_id,
            priceFen,
            String(body.note || ''),
            JSON.stringify([]),
          ],
        )
      }
      return loadAccount(conn, familyId, weekStart)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/** 删除核算项（草稿才可删） */
router.delete('/account/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 只允许删除当前家庭仍处于草稿的核算明细。
      await lockFamily(conn, familyId)
      const item = await getAccountItem(conn, familyId, id)
      if (item.account_status !== 'draft') throw badRequest('核算已确认，不能继续修改')
      await conn.query('DELETE FROM shopping_account_items WHERE id = ? AND account_id = ?', [
        item.id,
        item.account_id,
      ])
      return loadAccount(conn, familyId, item.week_start)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/** 确认核算：置 done + 锁定，并按实付金额写入一条支出记录 */
router.post('/account/:id/confirm', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 锁住当前家庭后重查核算状态，重复确认不会新增第二条支出。
      await lockFamily(conn, familyId)
      const [rows] = await conn.query(
        'SELECT * FROM shopping_accounts WHERE id = ? AND family_id = ? LIMIT 1',
        [id, familyId],
      )
      const account = rows[0]
      if (!account) throw notFound('核算清单不存在')
      if (account.status !== 'draft') throw badRequest('核算已确认，不能继续修改')

      // 在同一事务核对明细总额并写入核算状态和本家庭的支出。
      const [itemRows] = await conn.query(
        'SELECT price_fen FROM shopping_account_items WHERE account_id = ?',
        [account.id],
      )
      const actualAmountFen = itemRows.reduce((sum, item) => sum + (Number(item.price_fen) || 0), 0)
      const summary = JSON.stringify({ itemCount: itemRows.length, actualAmountFen })
      const confirmedAt = formatDate(new Date())
      await conn.query(
        'UPDATE shopping_accounts SET status = ?, summary = ?, confirmed_at = ? WHERE id = ? AND family_id = ?',
        ['done', summary, confirmedAt, account.id, familyId],
      )
      await conn.query(
        'INSERT INTO expenses (family_id, date, amount_fen, category_id, note) VALUES (?, ?, ?, NULL, ?)',
        [familyId, confirmedAt, actualAmountFen, `采购核算 ${account.week_start}`],
      )
      return loadAccount(conn, familyId, account.week_start)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

export default router
