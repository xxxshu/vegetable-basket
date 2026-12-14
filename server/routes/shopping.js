// 采购清单：沿用计划自动生成和手动编辑，所有写入按家庭串行。
// 聚合口径：调用 src/utils/aggregate.js 纯函数；库存与日期由路由外的输入组装层提供。
import { Router } from 'express'

import {
  aggregateShoppingList,
  UNMERGEABLE_GROUP_NAME,
  WATER_NAME_REGEX,
} from '../../src/utils/aggregate.js'
import { STORAGE_METHODS, UNITS } from '../../src/utils/constants.js'
import { getBeijingDate, getWeekStart } from '../../src/utils/date.js'
import { classifyFoodName, FOOD_CATEGORY_ID } from '../../src/utils/foodCategory.js'
import { canMerge, normalize, toDisplay } from '../../src/utils/unit.js'
import { withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import {
  buildPlanSignature,
  buildShoppingInput,
  getPendingShoppingItems,
} from '../utils/business.js'
import { badRequest, notFound } from '../utils/errors.js'
import { lockFamilyActor, recordFamilyActivity } from '../utils/family-activities.js'
import { parseJson } from '../utils/mappers.js'
import { addPantryBatch, getDefaultStorage, getStorageAdvice } from '../utils/pantry.js'

const router = Router()

// 家庭范围取自认证中间件查到的当前用户，管理员保留平台菜谱与字典入口。
router.use(authenticate, requireFamily)

// 与现有 DECIMAL(10,2) 对齐，采购始终保存整数个/克/毫升。
const MAX_SHOPPING_AMOUNT = 99999999

/** 只接受北京时间当前周，避免午夜跨周后把旧清单误当作新清单。 */
function currentWeek(value, today) {
  const week = getWeekStart(today)
  if (value !== undefined && value !== week) throw badRequest('采购清单仅支持本周，请刷新页面')
  return week
}

/** 未提供用量组仍可能有字典分类；无字典身份时才按名称兜底。 */
function getItemCategory(row) {
  return Number(row.ingredient_category_id ?? row.category_id ?? classifyFoodName(row.name))
}

/** 数量与单位必须同时有效，不根据名称猜测实际采购量。 */
function hasValidAmount(amount, unit) {
  return (
    Number.isInteger(amount) && amount > 0 && amount <= MAX_SHOPPING_AMOUNT && UNITS.includes(unit)
  )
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
  const isCondiment = getItemCategory(row) === FOOD_CATEGORY_ID.condiment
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
    checked: Boolean(row.checked),
    isCondiment,
    needsAmount: !isCondiment && (isUnknown || !hasValidAmount(amount, unit)),
    ...(!isCondiment ? getDefaultStorage(row.name) : {}),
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
    `SELECT si.*, i.category_id AS ingredient_category_id FROM shopping_items si
     LEFT JOIN ingredients i ON i.id = si.ingredient_id WHERE si.list_id = ?
     ORDER BY si.category_id, si.sort, si.id`,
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
 * body: { weekStart, rebuild? }。自动生成从不替换已存在的父清单。
 */
router.post('/generate', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const today = getBeijingDate()
    const weekStart = currentWeek(req.body?.weekStart, today)
    const rebuild = req.body?.rebuild === true
    const list = await withTransaction(async (conn) => {
      // 先锁本家庭，再读取同一家庭的计划与清单，重建和手动修改不会交错。
      await lockFamilyActor(conn, req.user)

      const [existingRows] = await conn.query(
        'SELECT * FROM shopping_lists WHERE family_id = ? AND week_start = ? LIMIT 1',
        [familyId, weekStart],
      )
      const existing = existingRows[0]
      // 两个标签页同时首次生成，或另一人先手动添加时，后到请求不会覆盖已有行。
      if (existing && !rebuild) return loadPurchaseList(conn, familyId, weekStart)

      const weekItems = await getPendingShoppingItems(familyId, weekStart, today, conn)
      if (!existing && !weekItems.length) return null
      const planSignature = buildPlanSignature(weekItems)

      // 沿用聚合纯函数；计划、可用库存和常备调料都限定在认证家庭。
      const aggregation = aggregateShoppingList(
        await buildShoppingInput(familyId, weekItems, today, conn),
      )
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

/** 查询不会写清单；同时返回首次生成和明确重建各自的界面状态。 */
router.get('/', async (req, res, next) => {
  try {
    const today = getBeijingDate()
    const weekStart = currentWeek(req.query.weekStart, today)
    const { familyId } = req.user
    const state = await withTransaction(async (conn) => {
      // 快照和明细按同一视图读取，不能把空清单当成不存在。
      const list = await loadPurchaseList(conn, familyId, weekStart)
      const items = await getPendingShoppingItems(familyId, weekStart, today, conn)
      return {
        list,
        canGenerate: !list && items.length > 0,
        needsRebuild: Boolean(
          list &&
          (items.length || list.planSignature) &&
          list.planSignature !== buildPlanSignature(items),
        ),
      }
    })
    sendOk(res, state)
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
  if (!Number.isSafeInteger(id) || id <= 0) throw badRequest('采购项 ID 无效')
  // 只返回已通过父记录归属校验的明细，其他家庭的 ID 走相同的 404。
  const [rows] = await conn.query(
    `SELECT si.*, sl.week_start, i.category_id AS ingredient_category_id
     FROM shopping_items si
     JOIN shopping_lists sl ON sl.id = si.list_id
     LEFT JOIN ingredients i ON i.id = si.ingredient_id
     WHERE si.id = ? AND sl.family_id = ? LIMIT 1`,
    [id, familyId],
  )
  if (!rows[0]) throw notFound('采购项不存在')
  return rows[0]
}

/**
 * 人为修改选中状态或实际数量及单位；禁止一个请求混做两种动作。
 * body: { checked } 或 { amount, unit }
 */
router.patch('/items/:id', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const id = Number(req.params.id)
    const response = await withTransaction(async (conn) => {
      // 归属查询和数量修改在同一个家庭锁内完成。
      await lockFamilyActor(conn, req.user)
      const item = await getPurchaseItem(conn, familyId, id)
      currentWeek(item.week_start, getBeijingDate())
      const body = req.body || {}
      if (Object.hasOwn(body, 'checked')) {
        // 勾选与编辑独立，补数量不会丢掉已经选上的行。
        if (typeof body.checked !== 'boolean' || 'amount' in body || 'unit' in body)
          throw badRequest('勾选状态无效')
        await conn.query('UPDATE shopping_items SET checked = ? WHERE id = ? AND list_id = ?', [
          body.checked,
          item.id,
          item.list_id,
        ])
      } else {
        const { amount, unit } = body
        if (!hasValidAmount(amount, unit)) throw badRequest('请输入有效的正整数数量和单位')

        // 原缺量行补齐后回到原食材分类；不允许客户端改名称或分类。
        await conn.query(
          'UPDATE shopping_items SET amount = ?, unit = ?, is_unknown_amount = 0, category_id = ? WHERE id = ? AND list_id = ?',
          [amount, unit, getItemCategory(item), item.id, item.list_id],
        )
      }
      return loadPurchaseList(conn, familyId, item.week_start)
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
    const weekStart = currentWeek(body.weekStart, getBeijingDate())
    const response = await withTransaction(async (conn) => {
      // 先确认食材和单位可用，避免无效的录入创建空清单。
      await lockFamilyActor(conn, req.user)
      const ingredient = await getIngredientById(conn, Number(body.ingredientId))
      if (!ingredient || WATER_NAME_REGEX.test(ingredient.name))
        throw badRequest('请选择可采购的食材')
      const amount = body.amount
      const unit = String(body.unit || ingredient.unit_base)
      if (!hasValidAmount(amount, unit)) throw badRequest('请输入有效的正整数数量和单位')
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
         WHERE list_id = ? AND ingredient_id = ? AND unit = ? AND is_unknown_amount = 0 LIMIT 1`,
        [listId, ingredient.id, normalized.unit],
      )
      const existing = existingRows[0]
      if (existing) {
        // 新追加的需求尚未采购；已选行追加后重新视为待买。
        const total = Number(existing.amount) + normalized.amount
        if (!hasValidAmount(total, normalized.unit)) throw badRequest('合并后的采购数量超出上限')
        await conn.query(
          'UPDATE shopping_items SET amount = ?, source = ?, checked = 0 WHERE id = ? AND list_id = ?',
          [total, 'manual', existing.id, listId],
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
            String(body.note || '').slice(0, 300),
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
      await lockFamilyActor(conn, req.user)
      const item = await getPurchaseItem(conn, familyId, id)
      currentWeek(item.week_start, getBeijingDate())
      await conn.query('DELETE FROM shopping_items WHERE id = ? AND list_id = ?', [
        item.id,
        item.list_id,
      ])
      return loadPurchaseList(conn, familyId, item.week_start)
    })
    sendOk(res, response)
  } catch (error) {
    next(error)
  }
})

/** 仅处理提交时选中的明细。入库、动态和清除在同一事务完成。 */
router.post('/complete', async (req, res, next) => {
  try {
    const { familyId } = req.user
    const { weekStart: requestedWeek, mode, items } = req.body || {}
    if (mode !== 'clear' && mode !== 'pantry') throw badRequest('请选择完成方式')
    if (!Array.isArray(items) || !items.length) throw badRequest('请先勾选采购项')
    const ids = items.map((item) => item?.id)
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length)
      throw badRequest('采购项 ID 无效或重复')

    const result = await withTransaction(async (conn) => {
      // 家庭锁使批量确认与勾选、重建串行；等锁后再按北京日期决定入库日。
      const actor = await lockFamilyActor(conn, req.user)
      const today = getBeijingDate()
      const weekStart = currentWeek(requestedWeek, today)
      const [selected] = await conn.query(
        `SELECT si.*, i.category_id AS ingredient_category_id FROM shopping_items si
         JOIN shopping_lists sl ON sl.id = si.list_id
         LEFT JOIN ingredients i ON i.id = si.ingredient_id
         WHERE sl.family_id = ? AND sl.week_start = ? AND si.id IN (?) AND si.checked = 1
         ORDER BY si.id FOR UPDATE`,
        [familyId, weekStart, ids],
      )
      // 不返回其他家庭的数据；如果其中一项已清除或取消勾选，整批拒绝。
      if (selected.length !== ids.length) throw badRequest('选中的采购项已变化，请重新加载清单')

      // 仅清除模式直接走删除；入库模式才处理冰箱并记录动态。
      const names = []
      if (mode === 'pantry') {
        const choices = new Map(items.map(({ id, storageMethod }) => [id, storageMethod]))
        // 整批先校验再写；调味只清除，不验证数量也不计入动态。
        const payloads = selected.flatMap((row) => {
          const categoryId = getItemCategory(row)
          if (categoryId === FOOD_CATEGORY_ID.condiment) return []
          const amount = Number(row.amount)
          if (row.is_unknown_amount || !hasValidAmount(amount, row.unit))
            throw badRequest(`请先给「${row.name}」补填数量和单位`)
          const storageMethod =
            choices.get(Number(row.id)) ?? getDefaultStorage(row.name).storageMethod
          if (typeof storageMethod !== 'string' || !Object.hasOwn(STORAGE_METHODS, storageMethod))
            throw badRequest('请选择有效的存放方式')
          const { suggestedAt, ruleSource } = getStorageAdvice(row.name, storageMethod, today)
          return [
            {
              ingredientId: row.ingredient_id,
              name: row.name,
              categoryId,
              amount,
              unit: row.unit,
              boughtAt: today,
              storageMethod,
              packageExpiresAt: null,
              suggestedAt,
              ruleSource,
            },
          ]
        })
        // 复用手动入库的批次规则，跟动态及清单删除一起提交。
        for (const payload of payloads) {
          const batch = await addPantryBatch(conn, familyId, payload)
          names.push(batch.name)
        }
        if (names.length) {
          // 一次采购只写一条动态；255 字以内保留部分真实名称和总项数。
          const fullName = [...new Set(names)].join('、')
          const label =
            fullName.length <= 255
              ? fullName
              : `${fullName.slice(0, 230)}…（共 ${names.length} 项）`
          await recordFamilyActivity(conn, actor, 'pantry_added', label)
        }
      }

      // 即使删完也不删父清单，刷新时仍然知道该周已处理过。
      await conn.query('DELETE FROM shopping_items WHERE list_id = ? AND id IN (?)', [
        selected[0].list_id,
        ids,
      ])
      return {
        list: await loadPurchaseList(conn, familyId, weekStart),
        clearedCount: ids.length,
        storedCount: names.length,
      }
    })
    sendOk(res, result)
  } catch (error) {
    next(error)
  }
})

export default router
