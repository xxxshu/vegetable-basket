// 冰箱按家庭查询与写入批次；FoodKeeper 参考不会覆盖用户录入的包装日期。
import { Router } from 'express'

import { pool, withTransaction } from '../db/pool.js'
import { authenticate, requireFamily } from '../middleware/auth.js'
import { sendOk } from '../middleware/response.js'
import { STORAGE_METHODS, UNITS } from '../../src/utils/constants.js'
import { addDays, getBeijingDate } from '../../src/utils/date.js'
import { FOOD_CATEGORY_ID, classifyFoodName } from '../../src/utils/foodCategory.js'
import { normalize, toDisplay } from '../../src/utils/unit.js'
import { badRequest, notFound } from '../utils/errors.js'
import { getIngredientLookup } from '../utils/business.js'
import { lockFamilyActor, recordFamilyActivity } from '../utils/family-activities.js'
import { getEffectiveExpiry, getStorageAdvice, isCompatibleBatch } from '../utils/pantry.js'

const router = Router()

// 冰箱的列表、分页与写操作都使用当前家庭。
router.use(authenticate, requireFamily)

// 与数据库 INT UNSIGNED 对齐，拒绝数值溢出而不是交给 SQL 隐式截断。
const MAX_AMOUNT = 4294967295

/**
 * 冰箱行 → 前端字段（join 食材字典与品类，算剩余天数）
 * @param {object} row 查询行（含字典名称和分类）
 * @returns {object}
 */
function toPantryRow(row) {
  // DATE 是北京时间日历日；按 UTC 零点做差，不受服务器夏令时影响。
  const today = getBeijingDate()
  const effectiveExpiresAt = getEffectiveExpiry(row)
  const categoryId = row.category_id ?? row.ingredient_category_id ?? FOOD_CATEGORY_ID.other
  return {
    id: Number(row.id),
    familyId: Number(row.family_id),
    ingredientId: row.ingredient_id === null ? null : Number(row.ingredient_id),
    name: row.name || row.ingredient_name || '未知食材',
    categoryId,
    categoryName: row.category_name || '其他',
    amount: Number(row.amount),
    unit: row.unit,
    display: toDisplay(Number(row.amount), row.unit),
    boughtAt: row.bought_at,
    storageMethod: row.storage_method,
    packageExpiresAt: row.package_expires_at,
    suggestedAt: row.suggested_at,
    ruleSource: row.storage_rule,
    effectiveExpiresAt,
    expirySource: row.package_expires_at ? 'package' : row.suggested_at ? 'suggestion' : null,
    hasLegacyExpiry: row.legacy_expires_at !== null,
    daysLeft: effectiveExpiresAt
      ? (Date.parse(effectiveExpiresAt) - Date.parse(today)) / 86400000
      : null,
  }
}

// 查询冰箱行时统一 join 食材与品类，保证响应字段齐全
const PANTRY_SELECT = `
  SELECT p.*, i.name AS ingredient_name, i.category_id AS ingredient_category_id,
         c.name AS category_name
  FROM pantry_items p
  LEFT JOIN ingredients i ON i.id = p.ingredient_id
  LEFT JOIN categories c ON c.id = COALESCE(p.category_id, i.category_id)
`

/**
 * 按 id 查询一条冰箱行（写操作后返回给前端）
 * @param {number} familyId 已认证的家庭 ID
 * @param {number} id 冰箱行 id
 * @returns {Promise<object|null>}
 */
async function getPantryRowById(familyId, id, conn = pool) {
  const [rows] = await conn.query(`${PANTRY_SELECT} WHERE p.family_id = ? AND p.id = ?`, [
    familyId,
    id,
  ])
  return rows[0] ? toPantryRow(rows[0]) : null
}

/** 拒绝自动滚到下个月的无效日期，不让 MySQL 决定表单校验结果。 */
function validateDate(value, label) {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ||
    addDays(value, 0) !== value
  ) {
    throw badRequest(`${label}无效`)
  }
  return value
}

/** 新增与预览共用同一名称、存放方式和入库日校验。 */
function validateStorage(body, current = null) {
  const name = current?.name ?? (typeof body.name === 'string' ? body.name.trim() : '')
  if (!name || (!current && name.length > 20)) throw badRequest('请输入 20 个字以内的食材名称')
  const storageMethod = body.storageMethod ?? current?.storageMethod ?? null
  if (typeof storageMethod !== 'string' || !Object.hasOwn(STORAGE_METHODS, storageMethod)) {
    throw badRequest('请选择有效的存放方式')
  }
  const today = getBeijingDate()
  const boughtAt = validateDate(body.boughtAt ?? current?.boughtAt ?? today, '入库日期')
  // 将来入库还未发生，也无法形成有意义的库存或建议日期。
  if (boughtAt > today) throw badRequest('入库日期不能晚于今天')
  return { name, storageMethod, boughtAt }
}

/**
 * 校验并整理冰箱表单（新增/编辑共用）
 * @param {object} body 请求体
 * @param {object|null} current 编辑时的原行
 * @returns {Promise<object>} 可写入字段
 */
async function normalizePantryPayload(body, current = null) {
  // 编辑不根据名字重新归类，避免字典变动后悄悄改变旧批次的身份。
  if (current && body.name !== undefined && body.name !== current.name)
    throw badRequest('不能修改食材名称')
  const { name, storageMethod, boughtAt } = validateStorage(body, current)
  const ingredient = current ? null : (await getIngredientLookup()).get(name)
  const ingredientId = current ? current.ingredientId : (ingredient?.id ?? null)
  const categoryId = current?.categoryId ?? ingredient?.category_id ?? classifyFoodName(name)
  if (categoryId === FOOD_CATEGORY_ID.condiment) {
    throw badRequest('调味类食材不纳入冰箱管理')
  }

  // 表单与采购使用相同的七个最小单位；计数项不互换，数量不能无声取整。
  const rawAmount = body.amount === undefined ? current?.amount : body.amount
  const amount =
    typeof rawAmount === 'number' || typeof rawAmount === 'string' ? Number(rawAmount) : NaN
  if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT)
    throw badRequest('数量须为有效的正整数')
  const unit = String(body.unit ?? current?.unit ?? 'g')
  if (!UNITS.includes(unit)) throw badRequest('食材单位不合法')

  // 区分没有传字段和显式清空；包装允许填写已过期日期以记录真实状态。
  const rawPackage =
    body.packageExpiresAt === undefined ? current?.packageExpiresAt : body.packageExpiresAt
  const packageExpiresAt =
    rawPackage == null || rawPackage === '' ? null : validateDate(rawPackage, '包装到期日')
  const { suggestedAt, ruleSource } = getStorageAdvice(name, storageMethod, boughtAt)
  return {
    ingredientId,
    name,
    categoryId,
    amount,
    unit,
    boughtAt,
    storageMethod,
    packageExpiresAt,
    suggestedAt,
    ruleSource,
  }
}

/** 只预览存放参考，不写库存；与保存使用同一套规则，不重复做前端日期推算。 */
router.get('/storage-advice', (req, res, next) => {
  try {
    const { name, storageMethod, boughtAt } = validateStorage(req.query)
    sendOk(res, getStorageAdvice(name, storageMethod, boughtAt))
  } catch (error) {
    next(error)
  }
})

/**
 * 查询冰箱：不传 page 返回数组（冰箱页分类/临期面板一次取全量）；传 page 返回分页对象。
 * 调味类不返回（即便库里有历史数据）。
 */
router.get('/', async (req, res, next) => {
  try {
    const keyword = String(req.query.keyword || '').trim()
    const categoryId =
      req.query.categoryId === undefined || req.query.categoryId === ''
        ? null
        : Number(req.query.categoryId)
    // 家庭条件在分页和无分页请求中始终生效。
    const params = [req.user.familyId, FOOD_CATEGORY_ID.other, FOOD_CATEGORY_ID.condiment]
    const conditions = ['p.family_id = ?', 'COALESCE(p.category_id, i.category_id, ?) <> ?']
    if (keyword) {
      conditions.push('COALESCE(p.name, i.name) LIKE ?')
      params.push(`%${keyword}%`)
    }
    if (categoryId !== null) {
      conditions.push('COALESCE(p.category_id, i.category_id, ?) = ?')
      params.push(FOOD_CATEGORY_ID.other, categoryId)
    }
    // 先按有效日期升序；没有日期的行留在最后，不占用临期分组。
    const [rows] = await pool.query(
      `${PANTRY_SELECT} WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(p.package_expires_at, p.suggested_at) IS NULL,
         COALESCE(p.package_expires_at, p.suggested_at), p.id`,
      params,
    )
    const list = rows.map(toPantryRow)
    if (req.query.page !== undefined && req.query.page !== '') {
      const page = Math.max(1, Number(req.query.page) || 1)
      const pageSize = Math.max(1, Math.min(100, Number(req.query.pageSize) || 10))
      const start = (page - 1) * pageSize
      sendOk(res, { list: list.slice(start, start + pageSize), total: list.length, page, pageSize })
      return
    }
    sendOk(res, list)
  } catch (error) {
    next(error)
  }
})

/** 新增冰箱食材 */
router.post('/', async (req, res, next) => {
  try {
    const payload = await normalizePantryPayload(req.body || {})
    const familyId = req.user.familyId
    const saved = await withTransaction(async (conn) => {
      // 空批次没有可锁的行；先锁家庭，也核对动态的操作者仍属于该家庭。
      const actor = await lockFamilyActor(conn, req.user)
      const [rows] = await conn.query(
        `SELECT * FROM pantry_items WHERE family_id = ? AND bought_at = ?
         AND storage_method = ? AND ingredient_id <=> ? ORDER BY id FOR UPDATE`,
        [familyId, payload.boughtAt, payload.storageMethod, payload.ingredientId],
      )
      const batch = rows.find((row) => isCompatibleBatch(row, payload))
      if (batch) {
        // 复用数量换算；不改批次身份、原入库日期或到期来源。
        const previous = normalize(batch.amount, batch.unit)
        const amount = previous.amount + payload.amount
        if (amount > MAX_AMOUNT) throw badRequest('合并后的数量超出上限')
        await conn.query(
          'UPDATE pantry_items SET amount = ?, unit = ? WHERE family_id = ? AND id = ?',
          [amount, previous.unit, familyId, batch.id],
        )
        // 手动追加同样是一次入库，记录批次的实际显示名称。
        await recordFamilyActivity(conn, actor, 'pantry_added', batch.name)
        return { ...(await getPantryRowById(familyId, batch.id, conn)), merged: true }
      }
      const [result] = await conn.query(
        `INSERT INTO pantry_items (family_id, ingredient_id, name, category_id, amount, unit,
          bought_at, storage_method, package_expires_at, suggested_at, storage_rule)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          familyId,
          payload.ingredientId,
          payload.name,
          payload.categoryId,
          payload.amount,
          payload.unit,
          payload.boughtAt,
          payload.storageMethod,
          payload.packageExpiresAt,
          payload.suggestedAt,
          payload.ruleSource,
        ],
      )
      // 与新增同一事务；失败时冰箱数量和动态一起回滚。
      await recordFamilyActivity(conn, actor, 'pantry_added', payload.name)
      return { ...(await getPantryRowById(familyId, result.insertId, conn)), merged: false }
    })
    sendOk(res, saved)
  } catch (error) {
    next(error)
  }
})

/** 编辑仅更新这条批次，不改名称、分类或自动合并。 */
router.put('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const familyId = req.user.familyId
    const current = await getPantryRowById(familyId, id)
    if (!current) throw notFound('冰箱记录不存在')

    const payload = await normalizePantryPayload(req.body || {}, current)
    // 写入和返回都检查家庭，缺失记录与其他家庭记录使用同一提示。
    const [result] = await pool.query(
      `UPDATE pantry_items SET amount = ?, unit = ?, bought_at = ?, storage_method = ?,
         package_expires_at = ?, suggested_at = ?, storage_rule = ? WHERE id = ? AND family_id = ?`,
      [
        payload.amount,
        payload.unit,
        payload.boughtAt,
        payload.storageMethod,
        payload.packageExpiresAt,
        payload.suggestedAt,
        payload.ruleSource,
        id,
        familyId,
      ],
    )
    if (!result.affectedRows) throw notFound('冰箱记录不存在')
    sendOk(res, await getPantryRowById(familyId, id))
  } catch (error) {
    next(error)
  }
})

/** 删除冰箱食材 */
router.delete('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    // 删除只影响当前家庭的记录。
    const [result] = await pool.query('DELETE FROM pantry_items WHERE id = ? AND family_id = ?', [
      id,
      req.user.familyId,
    ])
    if (!result.affectedRows) throw notFound('冰箱记录不存在')
    sendOk(res, { id })
  } catch (error) {
    next(error)
  }
})

export default router
