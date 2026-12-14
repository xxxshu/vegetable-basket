// 当前周采购清单缓存。切换家庭或退出时清理，不复用其他家庭的内容。
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'

import {
  addShoppingItem,
  completeShopping,
  deleteShoppingItem,
  generateShoppingList,
  getShoppingList,
  updateShoppingItem,
} from '@/api/shopping'

import { useUserStore } from './user'

export const useShoppingStore = defineStore('shopping', () => {
  const userStore = useUserStore()
  // 使用服务端登录态中的家庭身份来约束本地缓存
  const familyId = computed(() => userStore.userInfo?.familyId ?? null)
  // 采购清单：{ id, weekStart, groups, unmergeableGroup, summary }
  const purchaseList = ref(null)
  // 当前周起始日
  const weekStart = ref('')
  // 列表加载中
  const loading = ref(false)
  // 服务端是本周剩余需求的唯一计算方，页面不另算指纹。
  const canGenerate = ref(false)
  const needsRebuild = ref(false)
  // 登录态变化后，旧请求也失去更新这个缓存的资格
  let loadVersion = 0
  watch(
    [() => userStore.token, familyId],
    () => {
      loadVersion += 1
      purchaseList.value = null
      weekStart.value = ''
      loading.value = false
      canGenerate.value = false
      needsRebuild.value = false
    },
    { flush: 'sync' },
  )

  /**
   * 将完整清单写入当前缓存，忽略旧家庭请求迟到的响应。
   * @param {object} list 接口返回的清单
   * @returns {boolean} 是否已写入当前家庭的缓存
   */
  function saveList(list) {
    if (!list || list.familyId !== familyId.value || list.weekStart !== weekStart.value)
      return false
    purchaseList.value = list
    return true
  }

  // 采购清单条目数
  const purchaseItemCount = computed(() => {
    return purchaseList.value?.summary.itemCount ?? 0
  })

  /**
   * 读取当前家庭指定周的清单及服务端的重建状态。
   * @param {string} week 周一日期
   * @returns {Promise<boolean>} 本次状态是否已应用；读取失败不代表该周没有清单
   */
  async function fetchPurchaseList(week) {
    // 后发请求与切换登录态都会使旧的读取失效
    const version = ++loadVersion
    weekStart.value = week
    loading.value = true
    try {
      const state = await getShoppingList({ weekStart: week })
      // 请求期间切换账号或发起了更新的读取：不再写缓存和加载状态。
      if (version !== loadVersion) return false
      if (!saveList(state.list)) purchaseList.value = null
      canGenerate.value = state.canGenerate
      needsRebuild.value = state.needsRebuild
      return true
    } catch {
      // 读取失败不等同清单不存在，不能因此重建。
      return false
    } finally {
      if (version === loadVersion) loading.value = false
    }
  }

  /**
   * 生成 / 重新生成采购清单
   * @param {boolean} rebuild 用户是否已确认重建
   */
  async function generate(rebuild = false) {
    const version = loadVersion
    // 再读一次状态：本次自动请求可能取得别的家庭成员已经手动建立的清单。
    await generateShoppingList({ weekStart: weekStart.value, rebuild })
    return version === loadVersion && (await fetchPurchaseList(weekStart.value))
  }

  /**
   * 勾选或修改采购量：整体替换才能同步分组和汇总。
   * @param {object} item 采购项
   * @param {object} data 勾选状态或实际数量单位
   */
  async function updatePurchaseItem(item, data) {
    const version = loadVersion
    const list = await updateShoppingItem(item.id, data)
    if (version === loadVersion) saveList(list)
  }

  /** 手动添加采购项（返回整份清单，直接替换） */
  async function addPurchaseItem(data) {
    const version = loadVersion
    const list = await addShoppingItem({ weekStart: weekStart.value, ...data })
    if (version === loadVersion && saveList(list)) {
      if (canGenerate.value) needsRebuild.value = true
      canGenerate.value = false
    }
    return list
  }

  /** 删除采购项 */
  async function removePurchaseItem(item) {
    const version = loadVersion
    const list = await deleteShoppingItem(item.id)
    if (version === loadVersion) saveList(list)
  }

  /** 保存批量结果，只更新发起请求时所在家庭与周的清单。 */
  async function completePurchase(mode, items) {
    const version = loadVersion
    const result = await completeShopping({ weekStart: weekStart.value, mode, items })
    if (version === loadVersion) saveList(result.list)
    return result
  }

  return {
    purchaseList,
    weekStart,
    loading,
    purchaseItemCount,
    canGenerate,
    needsRebuild,
    fetchPurchaseList,
    generate,
    updatePurchaseItem,
    addPurchaseItem,
    removePurchaseItem,
    completePurchase,
  }
})
