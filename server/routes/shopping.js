// 采购清单：沿用计划自动生成和手动编辑，所有写入按家庭串行。
// 聚合口径：直接复用前端同款纯函数 src/utils/aggregate.js，保证「前后端双算」结果一致。
import { Router } from 'express'

import { aggregateShoppingList, UNMERGEABLE_GROUP_NAME } from '../../src/utils/aggregate.js'
import { getBeijingDate, getWeekStart } from '../../src/utils/date.js'
import { canMerge, normalize, toDisplay } from '../../src/utils/unit.js'
import { withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { buildPlanSignature, buildShoppingInput } from '../utils/business.js'
import { badRequest, notFound } from '../utils/errors.js'
import { lockFamily } from '../utils/family-members.js'
import { parseJson } from '../utils/mappers.js'

const router = Router()

// 家庭范围取自认证中间件查到的当前用户，管理员保留平台菜谱与字典入口。
router.use(authenticate, requireFamily)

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
 * 按 id 读取食材行（采购手动添加会用到）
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

  itemRows.forEach((row) => {
    const item = toShoppingItemResponse(row)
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
    planSignature: list.plan_signature || '',
    createdAt: String(list.created_at || '').slice(0, 10),
    groups,
    unmergeableGroup: { categoryName: UNMERGEABLE_GROUP_NAME, items: unmergeableItems },
    summary: {
      itemCount: itemRows.length,
      groupCount: groups.length,
      recipeCount: Number(list.recipe_count) || 0,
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
 * @param {any[][]} rows 行数据
 */
async function insertShoppingItemRows(conn, rows) {
  const columns = [
    'list_id',
    'ingredient_id',
    'name',
    'amount',
    'unit',
    'category_id',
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
 * 生成 / 重新生成某周采购清单
 * body: { weekStart }
 */
router.post('/generate', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const weekStart = String(req.body?.weekStart || getWeekStart(getBeijingDate()))
    const list = await withTransaction(async (conn) => {
      // 先锁本家庭，再读取同一家庭的计划与清单，重建和手动修改不会交错。
      await lockFamily(conn, familyId)
      const input = await buildShoppingInput(familyId, weekStart, conn)
      if (input.weekItems.length === 0) throw badRequest('本周还没有排餐，无法生成采购清单')

      const [existingRows] = await conn.query(
        'SELECT * FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const existing = existingRows[0]
      const planSignature = buildPlanSignature(input.weekItems)
      // 两个标签页同时自动生成时，后到请求保留已生成的明细和手动改动。
      if (existing?.plan_signature === planSignature)
        return loadPurchaseList(conn, familyId, weekStart)

      // 沿用聚合纯函数，计划和常备调料均来自认证家庭。
      const aggregation = aggregateShoppingList(input)
      let listId
      if (existing) {
        // 父清单已按家庭和周定位，可以在事务内替换其全部明细。
        listId = existing.id
        await conn.query('DELETE FROM shopping_items WHERE list_id = ?', [listId])
        await conn.query(
          'UPDATE shopping_lists SET plan_signature = ?, recipe_count = ? WHERE id = ? AND family_id = ?',
          [planSignature, aggregation.summary.recipeCount, listId, familyId],
        )
      } else {
        const [result] = await conn.query(
          `INSERT INTO shopping_lists (family_id, week_start, plan_signature, recipe_count)
           VALUES (?, ?, ?, ?)`,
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
          'plan',
          item.note || '',
          1,
          JSON.stringify(item.sources || []),
          sort,
        ])
        sort += 1
      })
      await insertShoppingItemRows(conn, rows)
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
    const weekStart = String(req.query.weekStart || getWeekStart(getBeijingDate()))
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
 * @returns {Promise<object>} 含周起始日的明细
 */
async function getPurchaseItem(conn, familyId, id) {
  // 只返回已通过父记录归属校验的明细，其他家庭的 ID 走相同的 404。
  const [rows] = await conn.query(
    `SELECT si.*, sl.week_start
     FROM shopping_items si
     JOIN shopping_lists sl ON sl.id = si.list_id
     WHERE si.id = ? AND sl.family_id = ? LIMIT 1`,
    [id, familyId],
  )
  if (!rows[0]) throw notFound('采购项不存在')
  return rows[0]
}

/**
 * 修改采购清单项分量
 * body: { amount }
 */
router.patch('/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 归属查询和数量修改在同一个家庭锁内完成。
      await lockFamily(conn, familyId)
      const item = await getPurchaseItem(conn, familyId, id)

      // 按需购买没有结构化数量，不接受直接修改；可量化行必须录入正数。
      if (item.is_unknown_amount) throw badRequest('按需购买项不能直接修改分量')
      const amount = Math.round(Number(req.body?.amount))
      if (!Number.isFinite(amount) || amount <= 0) throw badRequest('分量必须大于 0')

      await conn.query('UPDATE shopping_items SET amount = ? WHERE id = ? AND list_id = ?', [
        amount,
        item.id,
        item.list_id,
      ])
      return toShoppingItemResponse(await getPurchaseItem(conn, familyId, id))
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/**
 * 手动添加采购项（同食材同单位合并）
 * body: { weekStart, ingredientId, amount, unit, note? }
 */
router.post('/items', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const body = req.body || {}
    const weekStart = String(body.weekStart || getWeekStart(getBeijingDate()))
    const response = await withTransaction(async (conn) => {
      // 先确认食材和单位可用，避免无效的录入创建空清单。
      await lockFamily(conn, familyId)
      const ingredient = await getIngredientById(conn, Number(body.ingredientId))
      if (!ingredient) throw badRequest('食材不存在')
      const amount = Math.round(Number(body.amount))
      if (!Number.isFinite(amount) || amount <= 0) throw badRequest('分量必须大于 0')
      const unit = String(body.unit || ingredient.unit_base)
      if (!canMerge(unit, ingredient.unit_base)) throw badRequest('单位与食材基准单位不可换算')
      const normalized = normalize(amount, unit)

      // 只读取本家庭的清单。首次手动添加与新建清单一起提交。
      const [listRows] = await conn.query(
        'SELECT id FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const list = listRows[0]
      let listId = list?.id
      if (!listId) {
        const [result] = await conn.query(
          `INSERT INTO shopping_lists (family_id, week_start, plan_signature, recipe_count)
           VALUES (?, ?, '', 0)`,
          [familyId, weekStart],
        )
        listId = result.insertId
      }

      // 同食材、同基准单位的可计量行累加，按需购买行继续单独展示。
      const [existingRows] = await conn.query(
        `SELECT * FROM shopping_items
         WHERE list_id = ? AND ingredient_id = ? AND unit = ? AND category_id IS NOT NULL LIMIT 1`,
        [listId, ingredient.id, normalized.unit],
      )
      const existing = existingRows[0]
      if (existing) {
        await conn.query(
          'UPDATE shopping_items SET amount = ?, source = ? WHERE id = ? AND list_id = ?',
          [Number(existing.amount) + normalized.amount, 'manual', existing.id, listId],
        )
      } else {
        await conn.query(
          `INSERT INTO shopping_items
            (list_id, ingredient_id, name, amount, unit, category_id, source, note, is_unknown_amount, sources, sort)
           VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, 0, ?, 0)`,
          [
            listId,
            ingredient.id,
            ingredient.name,
            normalized.amount,
            normalized.unit,
            ingredient.category_id,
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

/** 删除采购项 */
router.delete('/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 删除前联查父清单。家庭锁保护清单直到汇总读取完成。
      await lockFamily(conn, familyId)
      const item = await getPurchaseItem(conn, familyId, id)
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

export default router
