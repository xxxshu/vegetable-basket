// 当前周采购清单缓存。切换家庭或退出时清理，不复用其他家庭的内容。
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'

import {
  addShoppingItem,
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
  // 登录态变化后，旧请求也失去更新这个缓存的资格
  let loadVersion = 0
  watch(
    [() => userStore.token, familyId],
    () => {
      loadVersion += 1
      purchaseList.value = null
      weekStart.value = ''
      loading.value = false
    },
    { flush: 'sync' },
  )

  /**
   * 将完整清单写入当前缓存，忽略旧家庭请求迟到的响应。
   * @param {object} list 接口返回的清单
   * @returns {boolean} 是否已写入当前家庭的缓存
   */
  function saveList(list) {
    if (!list || list.familyId !== familyId.value) return false
    purchaseList.value = list
    return true
  }

  // 采购清单条目数
  const purchaseItemCount = computed(() => {
    if (!purchaseList.value) return 0
    return (
      purchaseList.value.groups.reduce((sum, group) => sum + group.items.length, 0) +
      purchaseList.value.unmergeableGroup.items.length
    )
  })

  /** 读取指定周的采购清单；成功才允许页面接着自动生成。 */
  async function fetchPurchaseList(week) {
    // 后发请求与切换登录态都会使旧的读取失效
    const version = ++loadVersion
    weekStart.value = week
    loading.value = true
    try {
      const list = await getShoppingList({ weekStart: week })
      if (version !== loadVersion) return false
      if (!saveList(list)) purchaseList.value = null
      return true
    } catch {
      // 读取失败不等同清单不存在，不能因此重建。
      return false
    } finally {
      if (version === loadVersion) loading.value = false
    }
  }

  /** 单独刷新采购清单（删除后保证统计同步） */
  async function refreshPurchaseList() {
    const version = loadVersion
    const list = await getShoppingList({ weekStart: weekStart.value })
    if (version !== loadVersion) return
    if (!saveList(list)) purchaseList.value = null
  }

  /**
   * 生成 / 重新生成采购清单
   * @param {string} week 周一日期
   */
  async function generate(week = weekStart.value) {
    const version = loadVersion
    const generated = await generateShoppingList({ weekStart: week })
    if (version === loadVersion && saveList(generated)) {
      weekStart.value = week
    }
    return generated
  }

  /**
   * 修改采购项分量：接口成功后再更新本地数据（展示单位由后端返回）
   * @param {object} item 采购项
   * @param {number} amount 新分量
   */
  async function updatePurchaseAmount(item, amount) {
    const version = loadVersion
    const updated = await updateShoppingItem(item.id, amount)
    if (version === loadVersion) Object.assign(item, updated)
  }

  /** 手动添加采购项（返回整份清单，直接替换） */
  async function addPurchaseItem(data) {
    const version = loadVersion
    const list = await addShoppingItem({ weekStart: weekStart.value, ...data })
    if (version === loadVersion) saveList(list)
    return list
  }

  /** 删除采购项 */
  async function removePurchaseItem(item) {
    const version = loadVersion
    await deleteShoppingItem(item.id)
    if (version === loadVersion) await refreshPurchaseList()
  }

  return {
    purchaseList,
    weekStart,
    loading,
    purchaseItemCount,
    fetchPurchaseList,
    refreshPurchaseList,
    generate,
    updatePurchaseAmount,
    addPurchaseItem,
    removePurchaseItem,
  }
})
