import { computed, onActivated, onMounted, onUnmounted, ref } from 'vue'

import { getBeijingDate, getBeijingMealTime, getWeekStart } from '@/utils/date'

/**
 * 计划与采购共用北京时间，不随设备时区改变。挂载时登记监听，卸载时清理。
 * @returns {object} 当天、当周周一和当前餐次三个 computed 值
 */
export function usePlanClock() {
  const now = ref(new Date())
  const today = computed(() => getBeijingDate(now.value))
  const weekStart = computed(() => getWeekStart(today.value))
  const currentMeal = computed(() => getBeijingMealTime(now.value).mealType)
  let timer

  /** 切到下一餐或新一天时更新；从后台返回也按当前时钟重新安排。 */
  function syncClock() {
    now.value = new Date()
    clearTimeout(timer)
    // 每次同步后只预约下一次餐次或日期切换，不逐秒轮询。
    timer = setTimeout(syncClock, getBeijingMealTime(now.value).delay)
  }

  // 睡眠、后台节流与缓存激活后不能沿用进页面时的那一天。
  onMounted(() => {
    syncClock()
    window.addEventListener('focus', syncClock)
    window.addEventListener('pageshow', syncClock)
    document.addEventListener('visibilitychange', syncClock)
  })
  onActivated(syncClock)
  // 离开页面后停止计时与全局监听，避免重复挂载累积工作。
  onUnmounted(() => {
    clearTimeout(timer)
    window.removeEventListener('focus', syncClock)
    window.removeEventListener('pageshow', syncClock)
    document.removeEventListener('visibilitychange', syncClock)
  })

  return { today, weekStart, currentMeal }
}
