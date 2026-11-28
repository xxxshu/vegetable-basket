// 采购清单 / 核算清单接口（R9b）
// 流程：计划 → 自动生成采购清单（按计划指纹）→ 改分量/手动加 → 确认锁定 → 生成核算草稿 → 录入实付 → 确认核算写支出
// 聚合口径：直接复用前端同款纯函数 src/utils/aggregate.js，保证「前后端双算」结果一致。
import { Router } from 'express'

import { aggregateShoppingList } from '../../src/utils/aggregate.js'
import { formatDate, getWeekStart } from '../../src/utils/date.js'
import { canMerge, normalize, toDisplay } from '../../src/utils/unit.js'
import { pool, withTransaction } from '../db/pool.js'
import { authenticate } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import {
  UNMERGEABLE_GROUP_NAME,
  buildPlanSignature,
  buildShoppingInput,
  getWeekPlanItems,
} from '../utils/business.js'
import { badRequest, notFound } from '../utils/errors.js'
import { parseJson } from '../utils/mappers.js'

const router = Router()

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
 * @returns {Promise<Map<number, string>>}
 */
async function getCategoryNameMap() {
  const [rows] = await pool.query("SELECT id, name FROM categories WHERE type = 'ingredient'")
  return new Map(rows.map((row) => [Number(row.id), row.name]))
}

/**
 * 按 id 读取食材行（采购/核算手动添加与改价会用到）
 * @param {number} ingredientId 食材 id
 * @returns {Promise<object|null>}
 */
async function getIngredientById(ingredientId) {
  const [rows] = await pool.query('SELECT * FROM ingredients WHERE id = ? LIMIT 1', [ingredientId])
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
 * 读取某周采购清单完整响应（未生成返回 null）
 * @param {string} weekStart 周一日期
 * @returns {Promise<object|null>}
 */
async function loadPurchaseList(weekStart) {
  const [listRows] = await pool.query(
    'SELECT * FROM shopping_lists WHERE family_id = 1 AND week_start = ? LIMIT 1',
    [weekStart],
  )
  const list = listRows[0]
  if (!list) return null
  const [itemRows] = await pool.query(
    'SELECT * FROM shopping_items WHERE list_id = ? ORDER BY category_id, sort, id',
    [list.id],
  )
  return buildPurchaseListResponse(list, itemRows, await getCategoryNameMap())
}

/**
 * 批量插入采购清单项
 * @param {import('mysql2/promise').PoolConnection} conn 事务连接
 * @param {number} listId 清单 id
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
router.post('/generate', authenticate, async (req, res, next) => {
  try {
    const weekStart = String(req.body?.weekStart || getWeekStart(new Date()))
    const { items: planItems } = await getWeekPlanItems(weekStart)
    if (planItems.length === 0) throw badRequest('本周还没有排餐，无法生成采购清单')

    const [existingRows] = await pool.query(
      'SELECT * FROM shopping_lists WHERE family_id = 1 AND week_start = ? LIMIT 1',
      [weekStart],
    )
    const existing = existingRows[0]
    if (existing && existing.status !== 'draft') throw badRequest('采购清单已确认，不能重新生成')

    // 用与前端相同的聚合纯函数计算（输入来自数据库里的计划/菜谱/食材/家庭设置）
    const input = await buildShoppingInput(weekStart)
    const aggregation = aggregateShoppingList(input)
    const planSignature = buildPlanSignature(input.weekItems)

    await withTransaction(async (conn) => {
      let listId
      if (existing) {
        listId = existing.id
        await conn.query('DELETE FROM shopping_items WHERE list_id = ?', [listId])
        await conn.query(
          'UPDATE shopping_lists SET status = ?, plan_signature = ?, recipe_count = ?, confirmed_at = NULL WHERE id = ?',
          ['draft', planSignature, aggregation.summary.recipeCount, listId],
        )
      } else {
        const [result] = await conn.query(
          `INSERT INTO shopping_lists (family_id, week_start, status, plan_signature, recipe_count)
           VALUES (1, ?, 'draft', ?, ?)`,
          [weekStart, planSignature, aggregation.summary.recipeCount],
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
    })

    sendOk(res, await loadPurchaseList(weekStart))
  } catch (error) {
    next(error)
  }
})

/** 查询某周采购清单（未生成返回 null） */
router.get('/', authenticate, async (req, res, next) => {
  try {
    const weekStart = String(req.query.weekStart || getWeekStart(new Date()))
    sendOk(res, await loadPurchaseList(weekStart))
  } catch (error) {
    next(error)
  }
})

/**
 * 修改采购清单项分量（草稿才可改；金额/展示随分量重算）
 * body: { amount }
 */
router.patch('/items/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM shopping_items WHERE id = ? LIMIT 1', [id])
    const item = rows[0]
    if (!item) throw notFound('采购项不存在')
    const [listRows] = await pool.query('SELECT * FROM shopping_lists WHERE id = ? LIMIT 1', [
      item.list_id,
    ])
    if (!listRows[0]) throw notFound('采购清单不存在')
    if (listRows[0].status !== 'draft') throw badRequest('采购清单已确认，不能修改')

    const amount = Math.round(Number(req.body?.amount))
    if (!(amount > 0)) throw badRequest('分量必须大于 0')

    // 重新计价：仅可换算的 g/ml 且非按需购买项按均价计算
    let priceFen = Number(item.price_fen) || 0
    if (!item.is_unknown_amount && item.ingredient_id) {
      const ingredient = await getIngredientById(Number(item.ingredient_id))
      if (ingredient) priceFen = calcItemPriceFen(ingredient, amount, item.unit)
    }
    await pool.query('UPDATE shopping_items SET amount = ?, price_fen = ? WHERE id = ?', [
      amount,
      priceFen,
      id,
    ])
    const [updated] = await pool.query('SELECT * FROM shopping_items WHERE id = ? LIMIT 1', [id])
    sendOk(res, toShoppingItemResponse(updated[0]))
  } catch (error) {
    next(error)
  }
})

/**
 * 手动添加采购项（草稿才可加；同食材同单位合并）
 * body: { weekStart, ingredientId, amount, unit, note? }
 */
router.post('/items', authenticate, async (req, res, next) => {
  try {
    const body = req.body || {}
    const weekStart = String(body.weekStart || getWeekStart(new Date()))
    const ingredient = await getIngredientById(Number(body.ingredientId))
    if (!ingredient) throw badRequest('食材不存在')
    const amount = Math.round(Number(body.amount))
    if (!(amount > 0)) throw badRequest('分量必须大于 0')
    const unit = String(body.unit || ingredient.unit_base)
    if (!canMerge(unit, ingredient.unit_base)) throw badRequest('单位与食材基准单位不可换算')
    const normalized = normalize(amount, unit)

    // 没有清单时先建一个空草稿（与 Mock 行为一致）
    let [listRows] = await pool.query(
      'SELECT * FROM shopping_lists WHERE family_id = 1 AND week_start = ? LIMIT 1',
      [weekStart],
    )
    if (!listRows[0]) {
      const [result] = await pool.query(
        `INSERT INTO shopping_lists (family_id, week_start, status, plan_signature, recipe_count)
         VALUES (1, ?, 'draft', '', 0)`,
        [weekStart],
      )
      ;[listRows] = await pool.query('SELECT * FROM shopping_lists WHERE id = ?', [result.insertId])
    }
    const list = listRows[0]
    if (list.status !== 'draft') throw badRequest('采购清单已确认，不能修改')

    const priceFen = calcItemPriceFen(ingredient, normalized.amount, normalized.unit)
    const [existingRows] = await pool.query(
      `SELECT * FROM shopping_items
       WHERE list_id = ? AND ingredient_id = ? AND unit = ? AND category_id IS NOT NULL LIMIT 1`,
      [list.id, ingredient.id, normalized.unit],
    )
    if (existingRows[0]) {
      const existing = existingRows[0]
      await pool.query(
        'UPDATE shopping_items SET amount = ?, price_fen = ?, source = ? WHERE id = ?',
        [
          Number(existing.amount) + normalized.amount,
          Number(existing.price_fen) + priceFen,
          'manual',
          existing.id,
        ],
      )
    } else {
      await pool.query(
        `INSERT INTO shopping_items
          (list_id, ingredient_id, name, amount, unit, category_id, price_fen, source, note, is_unknown_amount, sources, sort)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, 0, ?, 0)`,
        [
          list.id,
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
    sendOk(res, await loadPurchaseList(weekStart))
  } catch (error) {
    next(error)
  }
})

/** 删除采购项（草稿才可删） */
router.delete('/items/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM shopping_items WHERE id = ? LIMIT 1', [id])
    const item = rows[0]
    if (!item) throw notFound('采购项不存在')
    const [listRows] = await pool.query('SELECT * FROM shopping_lists WHERE id = ? LIMIT 1', [
      item.list_id,
    ])
    if (!listRows[0]) throw notFound('采购清单不存在')
    if (listRows[0].status !== 'draft') throw badRequest('采购清单已确认，不能删除')
    await pool.query('DELETE FROM shopping_items WHERE id = ?', [id])
    const list = await loadPurchaseList(listRows[0].week_start)
    sendOk(res, { id, summary: list.summary })
  } catch (error) {
    next(error)
  }
})

/** 确认采购清单：置 confirmed 并锁定（空清单不能确认） */
router.post('/:id/confirm', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM shopping_lists WHERE id = ? LIMIT 1', [id])
    const list = rows[0]
    if (!list) throw notFound('采购清单不存在')
    if (list.status !== 'draft') throw badRequest('该采购清单已确认')
    const [countRows] = await pool.query(
      'SELECT COUNT(*) AS total FROM shopping_items WHERE list_id = ?',
      [id],
    )
    if (!Number(countRows[0].total)) throw badRequest('采购清单为空，不能确认')
    await pool.query('UPDATE shopping_lists SET status = ?, confirmed_at = ? WHERE id = ?', [
      'confirmed',
      formatDate(new Date()),
      id,
    ])
    sendOk(res, await loadPurchaseList(list.week_start))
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
 * 读取某周核算清单完整响应（未生成返回 null）
 * @param {string} weekStart 周一日期
 * @returns {Promise<object|null>}
 */
async function loadAccount(weekStart) {
  const [rows] = await pool.query(
    'SELECT * FROM shopping_accounts WHERE family_id = 1 AND week_start = ? LIMIT 1',
    [weekStart],
  )
  const account = rows[0]
  if (!account) return null
  const [itemRows] = await pool.query(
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

/** 查询某周核算清单（未生成返回 null） */
router.get('/account', authenticate, async (req, res, next) => {
  try {
    const weekStart = String(req.query.weekStart || getWeekStart(new Date()))
    sendOk(res, await loadAccount(weekStart))
  } catch (error) {
    next(error)
  }
})

/**
 * 从已确认采购清单生成核算草稿（已存在则直接返回）
 * body: { weekStart }
 */
router.post('/account', authenticate, async (req, res, next) => {
  try {
    const weekStart = String(req.body?.weekStart || getWeekStart(new Date()))
    const [shoppingRows] = await pool.query(
      'SELECT * FROM shopping_lists WHERE family_id = 1 AND week_start = ? LIMIT 1',
      [weekStart],
    )
    const list = shoppingRows[0]
    if (!list) throw badRequest('请先生成采购清单')
    if (list.status !== 'confirmed') throw badRequest('请先确认采购清单，再开始核算')

    const existing = await loadAccount(weekStart)
    if (existing) {
      sendOk(res, existing)
      return
    }

    const [itemRows] = await pool.query(
      'SELECT * FROM shopping_items WHERE list_id = ? ORDER BY category_id, sort, id',
      [list.id],
    )
    await withTransaction(async (conn) => {
      const [result] = await conn.query(
        `INSERT INTO shopping_accounts (family_id, week_start, status, summary)
         VALUES (1, ?, 'draft', NULL)`,
        [weekStart],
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
            // JSON 列读出来可能已被 mysql2 解析成数组，写回前统一序列化
            JSON.stringify(parseJson(item.sources, [])),
            sort,
          ],
        )
        sort += 1
      }
    })
    sendOk(res, await loadAccount(weekStart))
  } catch (error) {
    next(error)
  }
})

/**
 * 修改核算项分量 / 金额（草稿才可改）
 * body: { amount?, priceFen? }
 */
router.patch('/account/items/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM shopping_account_items WHERE id = ? LIMIT 1', [
      id,
    ])
    const item = rows[0]
    if (!item) throw notFound('核算项不存在')
    const [accountRows] = await pool.query('SELECT * FROM shopping_accounts WHERE id = ? LIMIT 1', [
      item.account_id,
    ])
    if (!accountRows[0]) throw notFound('核算清单不存在')
    if (accountRows[0].status !== 'draft') throw badRequest('核算已确认，不能继续修改')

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
      await pool.query(`UPDATE shopping_account_items SET ${updates.join(', ')} WHERE id = ?`, [
        ...params,
        id,
      ])
    }
    const [updated] = await pool.query(
      'SELECT * FROM shopping_account_items WHERE id = ? LIMIT 1',
      [id],
    )
    sendOk(res, toAccountItemResponse(updated[0]))
  } catch (error) {
    next(error)
  }
})

/**
 * 手动添加核算项（草稿才可加；同食材同单位合并）
 * body: { weekStart, ingredientId, amount, unit, priceFen?, note? }
 */
router.post('/account/items', authenticate, async (req, res, next) => {
  try {
    const body = req.body || {}
    const weekStart = String(body.weekStart || getWeekStart(new Date()))
    const [accountRows] = await pool.query(
      'SELECT * FROM shopping_accounts WHERE family_id = 1 AND week_start = ? LIMIT 1',
      [weekStart],
    )
    const account = accountRows[0]
    if (!account) throw notFound('核算清单不存在，请先确认采购清单')
    if (account.status !== 'draft') throw badRequest('核算已确认，不能继续修改')

    const ingredient = await getIngredientById(Number(body.ingredientId))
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

    const [existingRows] = await pool.query(
      'SELECT * FROM shopping_account_items WHERE account_id = ? AND ingredient_id = ? AND unit = ? LIMIT 1',
      [account.id, ingredient.id, normalized.unit],
    )
    if (existingRows[0]) {
      const existing = existingRows[0]
      await pool.query('UPDATE shopping_account_items SET amount = ?, price_fen = ? WHERE id = ?', [
        Number(existing.amount) + normalized.amount,
        Number(existing.price_fen) + priceFen,
        existing.id,
      ])
    } else {
      await pool.query(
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
    sendOk(res, await loadAccount(weekStart))
  } catch (error) {
    next(error)
  }
})

/** 删除核算项（草稿才可删） */
router.delete('/account/items/:id', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM shopping_account_items WHERE id = ? LIMIT 1', [
      id,
    ])
    const item = rows[0]
    if (!item) throw notFound('核算项不存在')
    const [accountRows] = await pool.query('SELECT * FROM shopping_accounts WHERE id = ? LIMIT 1', [
      item.account_id,
    ])
    if (!accountRows[0]) throw notFound('核算清单不存在')
    if (accountRows[0].status !== 'draft') throw badRequest('核算已确认，不能继续修改')
    await pool.query('DELETE FROM shopping_account_items WHERE id = ?', [id])
    sendOk(res, await loadAccount(accountRows[0].week_start))
  } catch (error) {
    next(error)
  }
})

/**
 * 确认核算：置 done + 锁定，并按实付金额写入一条支出记录
 */
router.post('/account/:id/confirm', authenticate, async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const [rows] = await pool.query('SELECT * FROM shopping_accounts WHERE id = ? LIMIT 1', [id])
    const account = rows[0]
    if (!account) throw notFound('核算清单不存在')
    if (account.status !== 'draft') throw badRequest('核算已确认，不能继续修改')

    const [itemRows] = await pool.query(
      'SELECT price_fen FROM shopping_account_items WHERE account_id = ?',
      [id],
    )
    const actualAmountFen = itemRows.reduce((sum, item) => sum + (Number(item.price_fen) || 0), 0)
    const confirmedAt = formatDate(new Date())
    await withTransaction(async (conn) => {
      await conn.query(
        'UPDATE shopping_accounts SET status = ?, summary = ?, confirmed_at = ? WHERE id = ?',
        ['done', JSON.stringify({ itemCount: itemRows.length, actualAmountFen }), confirmedAt, id],
      )
      await conn.query(
        'INSERT INTO expenses (family_id, date, amount_fen, category_id, note) VALUES (1, ?, ?, NULL, ?)',
        [confirmedAt, actualAmountFen, `采购核算 ${account.week_start}`],
      )
    })
    sendOk(res, await loadAccount(account.week_start))
  } catch (error) {
    next(error)
  }
})

export default router
