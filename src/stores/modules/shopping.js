// 采购清单 / 核算清单 store（S7 重构）：保存当前周两份清单的状态与所有写操作
// 采购清单：草稿可改 → 确认后锁定；核算清单：确认清单后自动生成，确认核算后锁定并写支出
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'

import {
  addShoppingAccountItem,
  addShoppingItem,
  confirmShoppingAccount,
  confirmShoppingList,
  createShoppingAccount,
  deleteShoppingAccountItem,
  deleteShoppingItem,
  generateShoppingList,
  getShoppingAccount,
  getShoppingList,
  updateShoppingAccountItem,
  updateShoppingItem,
} from '@/api/shopping'

import { useUserStore } from './user'

export const useShoppingStore = defineStore('shopping', () => {
  const userStore = useUserStore()
  // 使用服务端登录态中的家庭身份来约束本地缓存
  const familyId = computed(() => userStore.userInfo?.familyId ?? null)
  // 采购清单：{ id, weekStart, status: 'draft'|'confirmed', groups, unmergeableGroup, summary }
  const purchaseList = ref(null)
  // 核算清单：{ id, weekStart, status: 'draft'|'done', items, summary }
  const account = ref(null)
  // 当前周起始日
  const weekStart = ref('')
  // 列表加载中
  const loading = ref(false)
  // 登录态变化后，旧请求也失去更新这个缓存的资格
  let loadVersion = 0
  watch(
    [() => userStore.token, familyId],
    () => {
      loadVersion += 1
      purchaseList.value = null
      account.value = null
      weekStart.value = ''
      loading.value = false
    },
    { flush: 'sync' },
  )

  /**
   * 将完整清单写入指定缓存，忽略旧家庭请求迟到的响应。
   * @param {object} cache 采购或核算清单的 ref
   * @param {object} list 接口返回的清单
   * @returns {boolean} 是否已写入当前家庭的缓存
   */
  function saveList(cache, list) {
    if (!list || list.familyId !== familyId.value) return false
    cache.value = list
    return true
  }

  // 采购清单预估合计（分）：直接由清单项累加，改分量后无需重新请求即可实时更新
  const purchaseTotalFen = computed(() => {
    if (!purchaseList.value) return 0
    const groupsTotal = purchaseList.value.groups.reduce(
      (sum, group) => sum + group.items.reduce((groupSum, item) => groupSum + item.priceFen, 0),
      0,
    )
    const unmergeableTotal = purchaseList.value.unmergeableGroup.items.reduce(
      (sum, item) => sum + item.priceFen,
      0,
    )
    return groupsTotal + unmergeableTotal
  })

  // 采购清单条目数
  const purchaseItemCount = computed(() => {
    if (!purchaseList.value) return 0
    return (
      purchaseList.value.groups.reduce((sum, group) => sum + group.items.length, 0) +
      purchaseList.value.unmergeableGroup.items.length
    )
  })

  // 是否已确认采购清单（确认后锁定，可去核算）
  const isPurchaseConfirmed = computed(() => purchaseList.value?.status === 'confirmed')

  // 核算清单实付合计（分）：直接由核算项累加
  const accountTotalFen = computed(() => {
    if (!account.value) return 0
    return account.value.items.reduce((sum, item) => sum + item.priceFen, 0)
  })

  // 核算条目数
  const accountItemCount = computed(() => account.value?.items.length || 0)

  // 是否已完成核算（完成后锁定）
  const isAccountDone = computed(() => account.value?.status === 'done')

  /** 同时拉取某一周的采购清单与核算清单（未生成的为 null） */
  async function fetchAll(week) {
    // 后发请求与切换登录态都会使旧的读取失效
    const version = ++loadVersion
    weekStart.value = week
    loading.value = true
    try {
      const [purchase, shoppingAccount] = await Promise.all([
        getShoppingList({ weekStart: week }),
        getShoppingAccount({ weekStart: week }),
      ])
      if (version !== loadVersion) return
      if (!saveList(purchaseList, purchase)) purchaseList.value = null
      if (!saveList(account, shoppingAccount)) account.value = null
    } catch {
      if (version !== loadVersion) return
      purchaseList.value = null
      account.value = null
    } finally {
      if (version === loadVersion) loading.value = false
    }
  }

  /** 单独刷新采购清单（删除后保证统计同步） */
  async function refreshPurchaseList() {
    const version = loadVersion
    const list = await getShoppingList({ weekStart: weekStart.value })
    if (version !== loadVersion) return
    if (!saveList(purchaseList, list)) purchaseList.value = null
  }

  /**
   * 生成 / 重新生成采购清单
   * @param {string} week 周一日期
   */
  async function generate(week = weekStart.value) {
    const generated = await generateShoppingList({ weekStart: week })
    if (saveList(purchaseList, generated)) {
      weekStart.value = week
      account.value = null
    }
    return generated
  }

  /**
   * 修改采购项分量：接口成功后再更新本地数据（金额/展示由后端返回）
   * @param {object} item 采购项
   * @param {number} amount 新分量
   */
  async function updatePurchaseAmount(item, amount) {
    const updated = await updateShoppingItem(item.id, amount)
    Object.assign(item, updated)
  }

  /** 手动添加采购项（返回整份清单，直接替换） */
  async function addPurchaseItem(data) {
    const list = await addShoppingItem({ weekStart: weekStart.value, ...data })
    saveList(purchaseList, list)
    return list
  }

  /** 删除采购项 */
  async function removePurchaseItem(item) {
    const version = loadVersion
    await deleteShoppingItem(item.id)
    if (version === loadVersion) await refreshPurchaseList()
  }

  /** 确认采购清单（锁定） */
  async function confirmPurchase() {
    const list = await confirmShoppingList(purchaseList.value.id)
    saveList(purchaseList, list)
    return list
  }

  /** 从已确认采购清单生成核算草稿（重复调用返回已有草稿） */
  async function createAccount() {
    const list = await createShoppingAccount({ weekStart: weekStart.value })
    saveList(account, list)
    return list
  }

  /**
   * 修改核算项分量
   * @param {object} item 核算项
   * @param {number} amount 新分量（整数最小单位）
   */
  async function updateAccountAmount(item, amount) {
    const updated = await updateShoppingAccountItem(item.id, { amount })
    Object.assign(item, updated)
  }

  /**
   * 修改核算项金额
   * @param {object} item 核算项
   * @param {number} priceFen 新金额（分）
   */
  async function updateAccountPrice(item, priceFen) {
    const updated = await updateShoppingAccountItem(item.id, { priceFen })
    Object.assign(item, updated)
  }

  /** 手动添加核算项 */
  async function addAccountItem(data) {
    const list = await addShoppingAccountItem({ weekStart: weekStart.value, ...data })
    saveList(account, list)
    return list
  }

  /** 删除核算项 */
  async function removeAccountItem(item) {
    const list = await deleteShoppingAccountItem(item.id)
    saveList(account, list)
    return list
  }

  /** 确认核算：锁定 + 写入支出 */
  async function confirmAccount() {
    const list = await confirmShoppingAccount(account.value.id)
    saveList(account, list)
    return list
  }

  return {
    purchaseList,
    account,
    weekStart,
    loading,
    purchaseTotalFen,
    purchaseItemCount,
    isPurchaseConfirmed,
    accountTotalFen,
    accountItemCount,
    isAccountDone,
    fetchAll,
    refreshPurchaseList,
    generate,
    updatePurchaseAmount,
    addPurchaseItem,
    removePurchaseItem,
    confirmPurchase,
    createAccount,
    updateAccountAmount,
    updateAccountPrice,
    addAccountItem,
    removeAccountItem,
    confirmAccount,
  }
})
