// 日期工具（S6 一周计划用；全部以「YYYY-MM-DD 字符串」在页面/接口间传递，避免时区偏移）
// 约定：一周从周一开始（getWeekStart 返回周一）

/** 补零：9 → '09' */
function pad(value) {
  return String(value).padStart(2, '0')
}

/**
 * 把 Date 或日期字符串格式化为 YYYY-MM-DD（使用本地时区）
 * 注意：不要用 toISOString()，它会转成 UTC，东八区可能少一天
 * @param {Date|string} date 日期
 * @returns {string} YYYY-MM-DD
 */
export function formatDate(date) {
  const target = date instanceof Date ? date : parseDate(date)
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`
}

/**
 * 取一个时刻在北京对应的日期，不依赖进程所在的时区。
 * @param {Date} [date] 待换算时刻，省略时用当前时间
 * @returns {string} 北京日期 YYYY-MM-DD
 */
export function getBeijingDate(date = new Date()) {
  // 偏移到东八区后取日历部分，沿用前后端 YYYY-MM-DD 契约。
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/**
 * 返回当前餐次和下次切换时机，供计划页预约更新。
 * @param {Date} [date] 待换算时刻，省略时用当前时间
 * @returns {object} mealType 和到下一段的毫秒数 delay
 */
export function getBeijingMealTime(date = new Date()) {
  // 将北京时间映射到 UTC 的时钟字段，避免浏览器时区和夏令时影响边界。
  const clock = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  const hour = clock.getUTCHours()
  const mealType = hour < 11 ? 'breakfast' : hour < 17 ? 'lunch' : 'dinner'
  // 早餐到 11 点、午餐到 17 点；24 点交给 Date 进位为次日 00:00。
  const nextHour = hour < 11 ? 11 : hour < 17 ? 17 : 24
  clock.setUTCHours(nextHour, 0, 0, 0)
  return { mealType, delay: clock.getTime() - date.getTime() - 8 * 60 * 60 * 1000 }
}

/**
 * 把 YYYY-MM-DD 解析为本地时区的 Date（当天 00:00:00）
 * @param {string} dateStr YYYY-MM-DD
 * @returns {Date}
 */
export function parseDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/**
 * 日期加减天数
 * @param {string} dateStr YYYY-MM-DD
 * @param {number} days 正数加、负数减
 * @returns {string} 计算后的 YYYY-MM-DD
 */
export function addDays(dateStr, days) {
  const date = parseDate(dateStr)
  date.setDate(date.getDate() + days)
  return formatDate(date)
}

/** 按日历加月：目标月没有原日号时停在月底，例如 1 月 31 日加一月。 */
export function addMonths(dateStr, months) {
  const date = parseDate(dateStr)
  const day = date.getDate()
  // 从月初跳转，避免 Date 先把不存在的日号滚进下一个月。
  date.setMonth(date.getMonth() + months, 1)
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  date.setDate(Math.min(day, lastDay))
  return formatDate(date)
}

/**
 * 取某日期所在周的周一
 * @param {Date|string} [date] 默认今天
 * @returns {string} 周一日期 YYYY-MM-DD
 */
export function getWeekStart(date = new Date()) {
  const target = date instanceof Date ? new Date(date) : parseDate(date)
  // getDay(): 周日=0，周一=1 … 周六=6 → 周日要回退 6 天，其余回退 day-1 天
  const weekday = target.getDay()
  const diff = weekday === 0 ? -6 : 1 - weekday
  target.setDate(target.getDate() + diff)
  return formatDate(target)
}

/**
 * 取一周的 7 天日期数组（从周一开始）
 * @param {string} weekStart 周一日期 YYYY-MM-DD
 * @returns {string[]} 7 个 YYYY-MM-DD
 */
export function getWeekDates(weekStart) {
  return Array.from({ length: 7 }, (_, index) => addDays(weekStart, index))
}

/**
 * 周范围展示文案：2026-11-24 ~ 11-30
 * @param {string} weekStart 周一日期
 * @returns {string}
 */
export function formatWeekRange(weekStart) {
  const start = parseDate(weekStart)
  const end = parseDate(addDays(weekStart, 6))
  const startText = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`
  const endText = `${pad(end.getMonth() + 1)}-${pad(end.getDate())}`
  return `${startText} ~ ${endText}`
}

/** 星期文案（周一开始） */
export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/**
 * 取日期对应的星期文案
 * @param {string} dateStr YYYY-MM-DD
 * @returns {string} 周一 / 周二 …
 */
export function getWeekdayLabel(dateStr) {
  const date = parseDate(dateStr)
  // getDay() 周日=0，转成"周一开始"的下标：周一=0 … 周日=6
  return WEEKDAY_LABELS[(date.getDay() + 6) % 7]
}
