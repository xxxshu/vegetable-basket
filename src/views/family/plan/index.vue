<!--
  一周计划（R4 重构）
  - 只显示本周：删除上周/下周/回到本周/复制上周；过去日期显示但禁用
  - 周预算：计划页可编辑（元输入/分存储），默认继承家庭设置；只写本周计划，不回写家庭设置
  - 添加/改份数/删除、生成采购清单保留；推荐抽屉迁入本页
  - 一键填入：从今天起把空着的午餐/晚餐依次填入推荐菜（份数 2，不覆盖已排）
  - 手机：7 天横向 chip + 选中日 3 餐卡片；桌面：7×3 网格 + 右侧汇总
-->
<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'

import { addPlanItem, deletePlanItem, getPlan, updatePlanItem, updatePlanBudget } from '@/api/plan'
import { getRecommendations } from '@/api/recommend'
import MealCell from '@/components/MealCell.vue'
import RecipeDetailDrawer from '@/components/RecipeDetailDrawer.vue'
import RecipePickerDrawer from '@/components/RecipePickerDrawer.vue'
import RecommendDrawer from '@/components/RecommendDrawer.vue'
import { MEAL_LABEL } from '@/utils/constants'
import {
  formatDate,
  formatWeekRange,
  getWeekDates,
  getWeekStart,
  getWeekdayLabel,
  isToday,
} from '@/utils/date'
import { formatMoney } from '@/utils/format'

const router = useRouter()

// 餐次顺序：桌面网格与手机日视图共用
const mealTypes = ['breakfast', 'lunch', 'dinner']
// 一键填入只处理午餐/晚餐（早餐通常简单，不占用推荐名额）
const FILL_IN_MEAL_TYPES = ['lunch', 'dinner']

// 本周起始日（R4 固定为本周，不再支持周切换）
const weekStart = getWeekStart(new Date())
// 本周 7 天日期（周一 → 周日）
const weekDates = getWeekDates(weekStart)
// 周范围文案：2026-11-24 ~ 11-30
const rangeText = formatWeekRange(weekStart)
// 今天日期：用于过去日期禁用、一键填入起点
const today = formatDate(new Date())

// 计划项 / 加载状态 / 预算
const items = ref([])
const loading = ref(false)
const budgetFen = ref(0)
// 预算输入框（元）；保存时转回分
const budgetYuan = ref(0)

// 手机端当前选中的日期（默认今天）
const selectedDate = ref(weekDates.includes(today) ? today : weekDates[0])

/**
 * 拉取本周计划
 * 副作用：更新 items / budgetFen / budgetYuan / loading
 */
async function fetchPlan() {
  loading.value = true
  try {
    const data = await getPlan({ weekStart })
    items.value = data.items
    // budgetFen 由后端返回：计划未单独设置时继承家庭周预算
    budgetFen.value = data.budgetFen ?? 0
    budgetYuan.value = budgetFen.value / 100
  } catch {
    items.value = []
  } finally {
    loading.value = false
  }
}

onMounted(fetchPlan)

/** 是否过去日期：过去只允许查看，不能添加/修改/删除 */
function isPast(date) {
  return date < today
}

// 按「日期 + 餐次」组织数据，模板直接取 itemsByCell[date][mealType]
const itemsByCell = computed(() => {
  const map = {}
  weekDates.forEach((date) => {
    map[date] = { breakfast: [], lunch: [], dinner: [] }
  })
  items.value.forEach((item) => {
    if (map[item.date]?.[item.mealType]) map[item.date][item.mealType].push(item)
  })
  return map
})

// 右栏汇总：全部由 computed 从计划项实时计算
const summary = computed(() => {
  // 已排餐数：计划项条数（每格可放多道菜，按"道"计数）
  const placedCount = items.value.length
  // 预估金额（分）：Σ 每份成本 × 份数；成本未知项按 0 计，单独统计数量提醒
  const totalCostFen = items.value.reduce(
    (sum, item) => sum + (item.unitCostFen || 0) * item.servings,
    0,
  )
  // 成本未知的菜数：导入菜谱多数没有单价，展示时提示"按已知成本估算"
  const costUnknownCount = items.value.filter((item) => !item.costKnown).length
  // 总热量：Σ 每份热量 × 份数；日均 = 总热量 / 7 天
  const totalCalories = items.value.reduce(
    (sum, item) => sum + (item.recipe.calories || 0) * item.servings,
    0,
  )
  return {
    placedCount,
    totalMeals: 21,
    totalCostFen,
    costUnknownCount,
    totalCalories,
    dailyCalories: Math.round(totalCalories / 7),
    remainingBudgetFen: budgetFen.value - totalCostFen,
  }
})

/**
 * 保存本周预算：元 → 分后调用接口
 * @param {number|undefined} value el-input-number 当前值（元）
 */
async function handleSaveBudget(value) {
  const nextYuan = Number(value)
  const nextFen = Number.isFinite(nextYuan) ? Math.max(0, Math.round(nextYuan * 100)) : 0
  try {
    await updatePlanBudget({ weekStart, budgetFen: nextFen })
    budgetFen.value = nextFen
    budgetYuan.value = nextFen / 100
    ElMessage.success('本周预算已保存')
  } catch {
    // 失败提示由请求层统一弹出；回滚输入框显示
    budgetYuan.value = budgetFen.value / 100
  }
}

// 选菜抽屉状态：记录"正在给哪一天、哪一餐选菜"
const picker = reactive({ visible: false, date: '', mealType: 'breakfast' })

/**
 * 点「+ 添加」：打开选菜抽屉
 * @param {{ date: string, mealType: string }} payload MealCell 抛出的格子信息
 */
function handleAdd({ date, mealType }) {
  // 过去日期兜底：即使通过其他方式触发也不允许添加
  if (isPast(date)) return
  Object.assign(picker, { visible: true, date, mealType })
}

/**
 * 选菜抽屉确定：添加计划项 → 刷新计划（汇总自动更新）
 * @param {{ recipe: object, servings: number }} payload
 */
async function handlePickerConfirm({ recipe, servings }) {
  try {
    await addPlanItem({
      weekStart,
      date: picker.date,
      mealType: picker.mealType,
      recipeId: recipe.id,
      servings,
    })
    ElMessage.success('已加入计划')
    await fetchPlan()
  } catch {
    // 失败提示由请求层统一弹出
  }
}

/**
 * 修改份数：弹输入框 → 调接口 → 刷新
 * @param {object} item 计划项
 */
async function handleEdit(item) {
  if (isPast(item.date)) return
  const value = await ElMessageBox.prompt(`修改「${item.recipe.title}」的份数`, '修改份数', {
    inputValue: String(item.servings),
    inputPattern: /^([1-9]|10)$/,
    inputErrorMessage: '请输入 1-10 的整数',
    confirmButtonText: '保存',
    cancelButtonText: '取消',
  })
    .then((result) => result.value)
    .catch(() => null)
  if (!value) return

  try {
    await updatePlanItem(item.id, { servings: Number(value) })
    ElMessage.success('份数已更新')
    await fetchPlan()
  } catch {
    // 失败提示由请求层统一弹出
  }
}

/**
 * 移除计划项：二次确认 → 调接口 → 刷新
 * @param {object} item 计划项
 */
async function handleRemove(item) {
  if (isPast(item.date)) return
  const confirmed = await ElMessageBox.confirm(`确定移除「${item.recipe.title}」吗？`, '移除提示', {
    type: 'warning',
    confirmButtonText: '移除',
    cancelButtonText: '取消',
  })
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return

  try {
    await deletePlanItem(item.id)
    ElMessage.success('已移除')
    await fetchPlan()
  } catch {
    // 失败提示由请求层统一弹出
  }
}

/**
 * 打开采购清单：R5 起采购页会根据本周计划自动生成/刷新清单，不再需要 query 触发
 */
function goShopping() {
  router.push('/shopping')
}

// 智能配菜抽屉 / 推荐详情抽屉
const recommendVisible = ref(false)
const recommendDetailVisible = ref(false)
const recommendRecipeId = ref(null)

/**
 * 推荐抽屉点「查看详情」：关闭推荐抽屉，打开菜谱详情抽屉
 * @param {object} recipe 菜谱摘要
 */
function handleRecommendViewDetail(recipe) {
  recommendRecipeId.value = recipe.id
  recommendDetailVisible.value = true
}

/** 推荐里加入计划成功：刷新本周计划与汇总 */
async function handleRecommendAdded() {
  await fetchPlan()
}

/** 详情抽屉点「文图做法」：跳转文图页（返回后计划页重新加载，不做状态缓存） */
function handleDetailOpenText(recipeId) {
  recommendDetailVisible.value = false
  router.push({ name: 'RecipeText', params: { id: recipeId } })
}

// 一键填入执行中：避免重复点击
const filling = ref(false)

/**
 * 一键填入：从今天起，把空着的午餐/晚餐按推荐顺序填入
 * - 推荐结果已按冰箱库存/预算/营养/忌口加权（见 utils/recommend.js）
 * - 不覆盖已排的格子，跳过本周已在计划里的菜
 * - 份数默认 2；填满或候选用尽停止
 */
async function handleAutoFill() {
  if (filling.value) return

  // 1. 收集今天及以后、午餐/晚餐还空着的格子
  const emptySlots = []
  weekDates.forEach((date) => {
    if (date < today) return
    FILL_IN_MEAL_TYPES.forEach((mealType) => {
      if (itemsByCell.value[date][mealType].length === 0) emptySlots.push({ date, mealType })
    })
  })
  if (emptySlots.length === 0) {
    ElMessage.warning('本周午餐/晚餐已经排满了')
    return
  }

  // 2. 拉推荐候选；过滤掉本周已经排过的菜，避免重复
  let candidates
  try {
    candidates = await getRecommendations({ weekStart })
  } catch {
    return
  }
  const plannedRecipeIds = new Set(items.value.map((item) => item.recipeId))
  candidates = candidates.filter((item) => !plannedRecipeIds.has(item.recipe.id))
  if (candidates.length === 0) {
    ElMessage.warning('暂时没有可用的推荐菜谱')
    return
  }

  // 3. 按"格子数 / 候选数"较小值填入
  const fillCount = Math.min(emptySlots.length, candidates.length)
  const confirmed = await ElMessageBox.confirm(
    `将用 ${fillCount} 道推荐菜填入 ${fillCount} 个空餐次（每餐 2 份），是否继续？`,
    '一键填入',
    { type: 'info', confirmButtonText: '开始填入', cancelButtonText: '取消' },
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return

  filling.value = true
  try {
    // 4. 依次写入；不覆盖已排格子（emptySlots 已是空位）
    for (let index = 0; index < fillCount; index += 1) {
      const slot = emptySlots[index]
      const candidate = candidates[index]
      await addPlanItem({
        weekStart,
        date: slot.date,
        mealType: slot.mealType,
        recipeId: candidate.recipe.id,
        servings: 2,
      })
    }
    ElMessage.success(`已填入 ${fillCount} 个餐次`)
    await fetchPlan()
  } catch {
    // 失败提示由请求层统一弹出；已成功的项保留，刷新保证展示一致
    await fetchPlan()
  } finally {
    filling.value = false
  }
}
</script>

<template>
  <section class="plan-page">
    <!-- 页头由本页拥有：标题与原 extra 操作保持对应 -->
    <header class="page-heading">
      <h1 class="page-title">一周计划</h1>
      <div class="page-actions">
        <div class="plan__extra">
          <span class="plan__range">{{ rangeText }}</span>
          <div class="plan__actions">
            <el-button type="primary" plain @click="recommendVisible = true">智能配菜</el-button>
            <el-button :loading="filling" @click="handleAutoFill">一键填入</el-button>
            <el-button type="primary" @click="goShopping">采购清单</el-button>
          </div>
        </div>
      </div>
    </header>

    <!-- 空周提示 -->
    <p v-if="items.length === 0 && !loading" class="plan__empty-tip">
      本周还没有排餐，点击格子里的「+ 添加」开始安排吧
    </p>

    <div v-loading="loading" class="plan">
      <!-- 桌面端：7×3 网格（第一列星期 + 三餐列） -->
      <div class="plan__grid plan__desktop">
        <div class="plan__corner"></div>
        <div v-for="meal in mealTypes" :key="meal" class="plan__head">
          {{ MEAL_LABEL[meal] }}
        </div>

        <template v-for="date in weekDates" :key="date">
          <!-- 星期 + 日期：今天高亮；过去日期置灰 -->
          <div class="plan__day" :class="{ 'is-today': isToday(date), 'is-past': isPast(date) }">
            <p class="plan__weekday">{{ getWeekdayLabel(date) }}</p>
            <p class="plan__date">{{ date.slice(5) }}</p>
          </div>
          <!-- 某天的三餐格子：过去日期禁用 -->
          <MealCell
            v-for="meal in mealTypes"
            :key="`${date}-${meal}`"
            :date="date"
            :meal-type="meal"
            :items="itemsByCell[date][meal]"
            :disabled="isPast(date)"
            @add="handleAdd"
            @edit="handleEdit"
            @remove="handleRemove"
          />
        </template>
      </div>

      <!-- 手机端：7 天横向 chip + 选中日三餐卡片 -->
      <div class="plan__mobile">
        <div class="plan__days">
          <button
            v-for="date in weekDates"
            :key="date"
            type="button"
            class="plan__day-chip"
            :class="{
              'is-active': selectedDate === date,
              'is-today': isToday(date),
              'is-past': isPast(date),
            }"
            @click="selectedDate = date"
          >
            <span class="plan__day-chip-weekday">{{ getWeekdayLabel(date) }}</span>
            <span class="plan__day-chip-date">{{ date.slice(5) }}</span>
          </button>
        </div>

        <div class="plan__mobile-day">
          <h3 class="plan__mobile-title">
            {{ getWeekdayLabel(selectedDate) }} {{ selectedDate.slice(5) }}
            <span v-if="isToday(selectedDate)" class="plan__today-tag">今天</span>
          </h3>
          <div v-for="meal in mealTypes" :key="meal" class="plan__mobile-meal">
            <p class="plan__mobile-meal-label">{{ MEAL_LABEL[meal] }}</p>
            <MealCell
              :date="selectedDate"
              :meal-type="meal"
              :items="itemsByCell[selectedDate][meal]"
              :disabled="isPast(selectedDate)"
              @add="handleAdd"
              @edit="handleEdit"
              @remove="handleRemove"
            />
          </div>
        </div>
      </div>

      <!-- 汇总：桌面右侧栏 / 手机下方 -->
      <aside class="plan__summary">
        <h3 class="plan__summary-title">本周汇总</h3>

        <!-- 本周预算：可编辑，只影响本周计划（不写家庭设置） -->
        <div class="plan__budget">
          <span class="plan__budget-label">本周预算</span>
          <el-input-number
            v-model="budgetYuan"
            :min="0"
            :step="10"
            :precision="0"
            size="small"
            controls-position="right"
            class="plan__budget-input"
            @change="handleSaveBudget"
          />
        </div>

        <div class="plan__summary-row">
          <span>已排餐数</span>
          <strong>{{ summary.placedCount }} / {{ summary.totalMeals }}</strong>
        </div>
        <div class="plan__summary-row">
          <span>预估金额</span>
          <strong>{{ formatMoney(summary.totalCostFen) }}</strong>
        </div>
        <div class="plan__summary-row">
          <span>剩余预算</span>
          <strong :class="{ 'is-over': summary.remainingBudgetFen < 0 }">
            {{ formatMoney(summary.remainingBudgetFen) }}
          </strong>
        </div>
        <div class="plan__summary-row">
          <span>总热量</span>
          <strong>{{ summary.totalCalories }} kcal</strong>
        </div>
        <div class="plan__summary-row">
          <span>日均热量</span>
          <strong>{{ summary.dailyCalories }} kcal</strong>
        </div>
        <p class="plan__summary-hint">
          金额按食材均价估算（每份成本 × 份数）
          <span v-if="summary.costUnknownCount > 0">
            ；{{ summary.costUnknownCount }} 道菜成本未知，按 0 计
          </span>
        </p>
      </aside>
    </div>

    <!-- 选菜抽屉 -->
    <RecipePickerDrawer
      v-model="picker.visible"
      :date="picker.date"
      :meal-type="picker.mealType"
      @confirm="handlePickerConfirm"
    />

    <!-- 智能配菜抽屉：迁入一周计划页（R4） -->
    <RecommendDrawer
      v-model="recommendVisible"
      @added="handleRecommendAdded"
      @view-detail="handleRecommendViewDetail"
    />

    <!-- 推荐菜谱详情抽屉：支持查看文图页/加入计划 -->
    <RecipeDetailDrawer
      v-model="recommendDetailVisible"
      :recipe-id="recommendRecipeId"
      @added="handleRecommendAdded"
      @open-text="handleDetailOpenText"
    />
  </section>
</template>

<style scoped lang="scss">
// 周范围文字
.plan__range {
  font-size: $font-size-base;
  color: $text-regular;
}

// 页头操作区：周范围 + 三个操作按钮
.plan__extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: $spacing-sm;
}

// 操作按钮行
.plan__actions {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;

  :deep(.el-button) {
    margin-left: 0;
  }
}

// 空周提示条
.plan__empty-tip {
  padding: $spacing-sm $spacing-md;
  margin-bottom: $spacing-md;
  font-size: $font-size-sm;
  color: $color-primary-dark;
  background-color: rgba($color-primary, 0.08);
  border-radius: $radius-sm;
}

// 主体：桌面左网格 + 右汇总；手机纵向
.plan {
  display: flex;
  gap: $spacing-lg;
  align-items: flex-start;
}

// 桌面网格：星期列 + 三餐列
.plan__grid {
  flex: 1;
  display: grid;
  grid-template-columns: 72px repeat(3, minmax(0, 1fr));
  gap: $spacing-sm;
  min-width: 0;
}

// 表头：早餐 / 午餐 / 晚餐
.plan__head {
  padding-bottom: $spacing-xs;
  font-size: $font-size-sm;
  font-weight: 600;
  color: $text-regular;
  text-align: center;
}

// 星期格子
.plan__day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 92px;
  color: $text-regular;
  background-color: $bg-page;
  border-radius: $radius-sm;
}

// 今天高亮
.plan__day.is-today {
  color: $color-primary-dark;
  background-color: rgba($color-primary, 0.12);
}

// 过去日期：降低存在感
.plan__day.is-past {
  color: $text-placeholder;
  opacity: 0.72;
}

// 星期文案
.plan__weekday {
  font-size: $font-size-sm;
  font-weight: 600;
}

// 日期文案
.plan__date {
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 手机日视图：默认隐藏（桌面显示网格）
.plan__mobile {
  display: none;
  flex: 1;
  min-width: 0;
}

// 7 天 chip 容器：横向可滑动（隐藏滚动条，手机用横滑）
.plan__days {
  display: flex;
  gap: $spacing-xs;
  padding-bottom: $spacing-sm;
  margin-bottom: $spacing-md;
  overflow-x: auto;
  border-bottom: 1px solid $border-color-light;

  &::-webkit-scrollbar {
    display: none;
  }
}

// 单日 chip
.plan__day-chip {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 0 0 auto;
  gap: 2px;
  min-width: 52px;
  padding: $spacing-xs $spacing-sm;
  font-size: $font-size-xs;
  color: $text-regular;
  cursor: pointer;
  background-color: $bg-page;
  border: 1px solid transparent;
  border-radius: $radius-sm;
}

// 选中日期：主色浅底 + 主色边框
.plan__day-chip.is-active {
  color: $color-primary-dark;
  background-color: rgba($color-primary, 0.12);
  border-color: rgba($color-primary, 0.4);
}

// 今天 chip：文字加粗
.plan__day-chip.is-today .plan__day-chip-weekday {
  color: $color-primary;
}

// 过去日期 chip：置灰
.plan__day-chip.is-past {
  opacity: 0.6;
}

// chip 内星期
.plan__day-chip-weekday {
  font-weight: 600;
}

// 选中日标题
.plan__mobile-title {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  margin-bottom: $spacing-md;
  font-size: $font-size-md;
  color: $text-primary;
}

// 今天标签
.plan__today-tag {
  padding: 1px 6px;
  font-size: $font-size-xs;
  font-weight: 400;
  color: $color-primary-dark;
  background-color: rgba($color-primary, 0.12);
  border-radius: $radius-sm;
}

// 手机单餐卡片：标题 + 格子
.plan__mobile-meal {
  display: flex;
  flex-direction: column;
  gap: $spacing-xs;
  margin-bottom: $spacing-md;
}

// 手机餐次标题
.plan__mobile-meal-label {
  font-size: $font-size-sm;
  font-weight: 600;
  color: $text-regular;
}

// 汇总作为独立白色分组，和左侧餐次平级，不再依附外层大卡片
.plan__summary {
  flex-shrink: 0;
  width: 260px;
  padding: $spacing-lg;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// 汇总标题
.plan__summary-title {
  margin-bottom: $spacing-md;
  font-size: $font-size-md;
  color: $text-primary;
}

// 预算编辑行
.plan__budget {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $spacing-sm;
  padding-bottom: $spacing-sm;
  margin-bottom: $spacing-sm;
  border-bottom: 1px solid $border-color-light;
}

// 预算文字
.plan__budget-label {
  font-size: $font-size-sm;
  color: $text-regular;
}

// 预算输入框：占满剩余宽度
.plan__budget-input {
  width: 120px;
}

// 汇总行
.plan__summary-row {
  display: flex;
  justify-content: space-between;
  padding: $spacing-xs 0;
  font-size: $font-size-sm;
  color: $text-regular;

  strong {
    color: $text-primary;
  }

  strong.is-over {
    color: var(--el-color-danger);
  }
}

// 汇总说明
.plan__summary-hint {
  margin-top: $spacing-md;
  font-size: $font-size-xs;
  line-height: 1.6;
  color: $text-secondary;
}

// 桌面：默认显示网格与右侧汇总
@media (min-width: #{$bp-mobile + 1}) {
  .plan__summary {
    position: sticky;
    top: 80px;
  }
}

// 平板仍展示周网格，但汇总移到下方，避免三餐被挤成窄列。
@media (min-width: #{$bp-mobile + 1px}) and (max-width: $bp-tablet) {
  .plan {
    flex-direction: column;
    align-items: stretch;
  }

  // 仅改变排布，保留预算与所有汇总数据。
  .plan__summary {
    position: static;
    width: 100%;
  }
}

// 手机断点：隐藏桌面网格，显示 day chip + 日视图；汇总下移
@media (max-width: $bp-mobile) {
  .plan {
    flex-direction: column;
    align-items: stretch;
  }

  // 页头：周范围独占一行，三个按钮等宽排列
  .plan__extra {
    width: 100%;
  }

  .plan__range {
    width: 100%;
  }

  .plan__actions {
    width: 100%;

    :deep(.el-button) {
      flex: 1;
    }
  }

  .plan__desktop {
    display: none;
  }

  .plan__mobile {
    display: block;
  }

  .plan__summary {
    width: 100%;
  }
}
</style>
