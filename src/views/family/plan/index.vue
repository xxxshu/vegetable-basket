<!--
  一周计划（R4 重构）
  - 排餐只显示今天到周日，本周汇总仍计周一到周日
  - 添加/改份数/删除、生成采购清单保留；推荐抽屉迁入本页
  - 一键填入：从今天起把空着的午餐/晚餐依次填入推荐菜（按家庭人数预填，不覆盖已排）
  - 手机：日期选择加三餐列表；桌面：网格与汇总左右排列
-->
<script setup>
import { computed, defineAsyncComponent, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { addPlanItem, deletePlanItem, getPlan, updatePlanItem } from '@/api/plan'
import { getRecommendations } from '@/api/recommend'
import { getCategoryShare, getRecipeDistribution } from '@/api/stats'
import MealCell from '@/components/MealCell.vue'
import RecipeDetailDrawer from '@/components/RecipeDetailDrawer.vue'
import RecipePickerDrawer from '@/components/RecipePickerDrawer.vue'
import RecommendDrawer from '@/components/RecommendDrawer.vue'
import { usePlanClock } from '@/composables/usePlanClock'
import { MEAL_LABEL } from '@/utils/constants'
import { formatWeekRange, getWeekDates, getWeekdayLabel } from '@/utils/date'

const router = useRouter()

// 餐次顺序：桌面网格与手机日视图共用
const mealTypes = Object.keys(MEAL_LABEL)
// 一键填入只处理午餐/晚餐（早餐通常简单，不占用推荐名额）
const FILL_IN_MEAL_TYPES = ['lunch', 'dinner']

// 跨天自动减少可选日期；统计仍由接口按完整周计算。
const { today, weekStart } = usePlanClock()
const weekDates = computed(() =>
  getWeekDates(weekStart.value).filter((date) => date >= today.value),
)
const rangeText = computed(() => formatWeekRange(weekStart.value))

// 计划数据与真实家庭人数
const items = ref([])
const loading = ref(false)
const planError = ref(false)
const memberCount = ref(0)
let planVersion = 0

// 手机端当前选中的日期（默认今天）
const selectedDate = ref(today.value)
const visibleDate = computed(() =>
  weekDates.value.includes(selectedDate.value) ? selectedDate.value : today.value,
)

// 沿用 ChartCard，图表依赖留在独立分块，不阻塞计划网格挂载。
const ChartCard = defineAsyncComponent(() => import('@/components/ChartCard.vue'))
const ingredientCounts = ref([])
const methodCounts = ref([])
const summaryLoading = ref(true)
const summaryError = ref(false)
let summaryVersion = 0

/** 读取两张本周图；重叠请求时只展示最后一次的结果。 */
async function fetchSummary() {
  const version = ++summaryVersion
  summaryLoading.value = true
  summaryError.value = false
  try {
    // 两个请求都不带历史周参数，服务端按认证家庭和北京时间选周。
    const [ingredients, methods] = await Promise.all([getCategoryShare(), getRecipeDistribution()])
    if (version !== summaryVersion) return
    ingredientCounts.value = ingredients
    methodCounts.value = methods
  } catch {
    // 错误和确实没有排菜是两种状态，不用空图掩盖请求失败。
    if (version === summaryVersion) summaryError.value = true
  } finally {
    if (version === summaryVersion) summaryLoading.value = false
  }
}

// 色标和扇区共用顺序，品类名称与精确值不依赖悬停。
const categoryColors = ['#205c45', '#946318', '#648564', '#b9473e', '#44687c', '#78665d', '#366c73']
const ingredientChartRows = computed(() =>
  ingredientCounts.value.map(({ categoryName, count }, index) => ({
    name: categoryName,
    value: count,
    color: categoryColors[index % categoryColors.length],
  })),
)

// 保留原环形图，各扇区比较不同食材种数。
const ingredientOption = computed(() => ({
  color: categoryColors,
  tooltip: { trigger: 'item', valueFormatter: (value) => `${value} 种` },
  series: [
    {
      type: 'pie',
      radius: ['48%', '74%'],
      label: { show: false },
      data: ingredientChartRows.value,
    },
  ],
}))

// 纵轴放做法长标签，使「未标明做法」在手机上也无需旋转或截断。
const methodOption = computed(() => ({
  color: ['#205c45'],
  grid: { top: 8, bottom: 24, left: 82, right: 38 },
  tooltip: { trigger: 'axis', valueFormatter: (value) => `${value} 份` },
  xAxis: { type: 'value', minInterval: 1 },
  yAxis: {
    type: 'category',
    inverse: true,
    axisLabel: { interval: 0 },
    data: methodCounts.value.map((row) => row.method),
  },
  series: [
    {
      type: 'bar',
      barMaxWidth: 18,
      label: { show: true, position: 'right' },
      data: methodCounts.value.map((row) => row.count),
    },
  ],
}))

/**
 * 拉取本周计划
 * 副作用：刷新计划与汇总，失败时保留上一次的有效计划
 */
async function fetchPlan() {
  const version = ++planVersion
  loading.value = true
  planError.value = false
  try {
    const data = await getPlan()
    if (version !== planVersion) return
    items.value = data.items
    memberCount.value = data.memberCount
  } catch {
    if (version === planVersion) planError.value = true
  } finally {
    if (version === planVersion) loading.value = false
  }
  if (version === planVersion) await fetchSummary()
}

watch(today, fetchPlan, { immediate: true })

/** 日期已经隐藏；弹窗在跨天后提交时仍用新日期兜底。 */
function isPast(date) {
  return date < today.value
}

// 按「日期 + 餐次」组织数据，模板直接取 itemsByCell[date][mealType]
const itemsByCell = computed(() => {
  const map = {}
  weekDates.value.forEach((date) => {
    map[date] = { breakfast: [], lunch: [], dinner: [] }
  })
  items.value.forEach((item) => {
    if (map[item.date]?.[item.mealType]) map[item.date][item.mealType].push(item)
  })
  return map
})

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
      weekStart: weekStart.value,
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
  // 已做计划是家庭共享记录，界面事件也不允许再进入编辑流程。
  if (isPast(item.date) || item.cookedServings > 0) return
  const value = await ElMessageBox.prompt(`修改「${item.recipe.title}」的份数`, '修改份数', {
    inputValue: String(item.servings),
    inputValidator: (input) => {
      if (!/^([1-9]|10)$/.test(input || '')) return '请输入 1–10 的整数'
      return true
    },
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
  if (isPast(item.date) || item.cookedServings > 0) return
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

// 推荐和已安排计划项共用一个详情抽屉；只有推荐可再次加入计划。
const recommendVisible = ref(false)
const detailVisible = ref(false)
const detailRecipeId = ref(null)
const showDetailAdd = ref(true)

/**
 * 推荐抽屉点「查看详情」：关闭推荐抽屉，打开菜谱详情抽屉
 * @param {object} recipe 菜谱摘要
 */
function handleRecommendViewDetail(recipe) {
  // 推荐菜还未加入，保留原有加入操作。
  showDetailAdd.value = true
  detailRecipeId.value = recipe.id
  detailVisible.value = true
}

/** 查看已安排项的完整做法；仅打开共享抽屉，不改计划项数据。 */
function handlePlannedDetail(item) {
  // 此菜已经在当前计划里，详情不重复提供加入入口。
  showDetailAdd.value = false
  detailRecipeId.value = item.recipeId
  detailVisible.value = true
}

/** 推荐里加入计划成功：刷新本周计划与汇总 */
async function handleRecommendAdded() {
  await fetchPlan()
}

/** 详情抽屉点「文图做法」：跳转文图页（返回后计划页重新加载，不做状态缓存） */
function handleDetailOpenText(recipeId) {
  detailVisible.value = false
  router.push({ name: 'RecipeText', params: { id: recipeId }, query: { from: 'plan-week' } })
}

// 一键填入执行中：避免重复点击
const filling = ref(false)

/**
 * 一键填入：从今天起，把空着的午餐/晚餐按推荐顺序填入
 * - 推荐以冰箱命中优先，工作日偏好简单做法
 * - 不覆盖已排的格子，跳过本周已在计划里的菜
 * - 每餐按实际家庭人数填入；填满或候选用尽停止
 */
async function handleAutoFill() {
  if (filling.value || loading.value || planError.value || !memberCount.value) return

  // 1. 收集今天及以后、午餐/晚餐还空着的格子
  const emptySlots = []
  weekDates.value.forEach((date) => {
    FILL_IN_MEAL_TYPES.forEach((mealType) => {
      if (itemsByCell.value[date][mealType].length === 0) emptySlots.push({ date, mealType })
    })
  })
  if (emptySlots.length === 0) {
    ElMessage.warning('本周午餐/晚餐已经排满了')
    return
  }

  filling.value = true
  try {
    // 2. 拉推荐候选；过滤掉本周已经排过的菜，避免重复
    const recommendations = await getRecommendations({ topN: 20 })
    const plannedRecipeIds = new Set(items.value.map((item) => item.recipeId))
    const candidates = recommendations.filter((item) => !plannedRecipeIds.has(item.recipe.id))
    if (candidates.length === 0) {
      ElMessage.warning('暂时没有可用的推荐菜谱')
      return
    }

    // 3. 按"格子数 / 候选数"较小值填入
    const fillCount = Math.min(emptySlots.length, candidates.length)
    const servings = Math.min(memberCount.value, 10)
    const confirmed = await ElMessageBox.confirm(
      `将用 ${fillCount} 道推荐菜填入 ${fillCount} 个空餐次（每餐 ${servings} 份），是否继续？`,
      '一键填入',
      { type: 'info', confirmButtonText: '开始填入', cancelButtonText: '取消' },
    )
      .then(() => true)
      .catch(() => false)
    if (!confirmed) return

    // 4. 依次写入；不覆盖已排格子（emptySlots 已是空位）
    for (let index = 0; index < fillCount; index += 1) {
      const slot = emptySlots[index]
      const candidate = candidates[index]
      await addPlanItem({
        weekStart: weekStart.value,
        date: slot.date,
        mealType: slot.mealType,
        recipeId: candidate.recipe.id,
        servings,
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
            <el-button :loading="filling" :disabled="loading || planError" @click="handleAutoFill"
              >一键填入</el-button
            >
            <el-button type="primary" @click="goShopping">采购清单</el-button>
          </div>
        </div>
      </div>
    </header>

    <!-- 空周提示 -->
    <p v-if="items.length === 0 && !loading && !planError" class="plan__empty-tip">
      本周还没有排餐，点击格子里的「+ 添加」开始安排吧
    </p>

    <!-- 计划读取失败时与真正的空计划区分。 -->
    <div v-if="planError" class="plan__notice" role="status">
      <span>暂时无法加载计划。</span>
      <el-button @click="fetchPlan">重试</el-button>
    </div>
    <div class="plan__body">
      <div v-loading="loading" class="plan">
        <!-- 桌面端：只渲染今天起的餐格，日期历史仍保存在数据库。 -->
        <div class="plan__grid plan__desktop">
          <div class="plan__corner"></div>
          <div v-for="meal in mealTypes" :key="meal" class="plan__head">
            {{ MEAL_LABEL[meal] }}
          </div>

          <!-- 桌面每个日期用同一套餐次；日期范围与下面整周汇总的统计范围不同。 -->
          <template v-for="date in weekDates" :key="date">
            <!-- 星期 + 日期：今天高亮。 -->
            <div class="plan__day" :class="{ 'is-today': date === today }">
              <p class="plan__weekday">{{ getWeekdayLabel(date) }}</p>
              <p class="plan__date">{{ date.slice(5) }}</p>
            </div>
            <!-- 某天的三餐格子：已做状态由共用餐格显示。 -->
            <MealCell
              v-for="meal in mealTypes"
              :key="`${date}-${meal}`"
              :date="date"
              :meal-type="meal"
              :items="itemsByCell[date][meal]"
              @add="handleAdd"
              @edit="handleEdit"
              @remove="handleRemove"
              @view-detail="handlePlannedDetail"
            />
          </template>
        </div>

        <!-- 手机端：从今天起的日期选择加单日三餐。 -->
        <div class="plan__mobile">
          <div class="plan__days">
            <button
              v-for="date in weekDates"
              :key="date"
              type="button"
              class="plan__day-chip"
              :class="{
                'is-active': visibleDate === date,
                'is-today': date === today,
              }"
              :aria-pressed="visibleDate === date"
              @click="selectedDate = date"
            >
              <span class="plan__day-chip-weekday">{{ getWeekdayLabel(date) }}</span>
              <span class="plan__day-chip-date">{{ date.slice(5) }}</span>
            </button>
          </div>

          <div class="plan__mobile-day">
            <h3 class="plan__mobile-title">
              {{ getWeekdayLabel(visibleDate) }} {{ visibleDate.slice(5) }}
              <span v-if="visibleDate === today" class="plan__today-tag">今天</span>
            </h3>
            <!-- 移动端仅展开选中日期，添加和编辑仍使用桌面端同一个餐格组件。 -->
            <div v-for="meal in mealTypes" :key="meal" class="plan__mobile-meal">
              <p class="plan__mobile-meal-label">{{ MEAL_LABEL[meal] }}</p>
              <MealCell
                :date="visibleDate"
                :meal-type="meal"
                :items="itemsByCell[visibleDate][meal]"
                @add="handleAdd"
                @edit="handleEdit"
                @remove="handleRemove"
                @view-detail="handlePlannedDetail"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- 汇总与周计划平级；窄屏按图依次阅读。 -->
      <section class="plan__summary" aria-labelledby="plan-summary-title">
        <header class="plan__summary-heading">
          <h2 id="plan-summary-title">本周汇总</h2>
          <p>统计周一至周日全部已排计划，包含过去日期。</p>
        </header>
        <div v-if="summaryError" class="plan__notice" role="status">
          <span>暂时无法加载本周汇总。</span>
          <el-button @click="fetchSummary">重试</el-button>
        </div>
        <div v-else class="plan__summary-grid">
          <ChartCard
            title="主要食材种数（按品类）"
            :option="ingredientOption"
            :height="224"
            :loading="summaryLoading"
            :empty="!ingredientCounts.length"
            empty-text="本周没有可统计的主要食材"
          >
            <!-- 精确值始终可扫读，环形图仅用于比较比例。 -->
            <ul
              v-if="ingredientCounts.length"
              class="plan__chart-values"
              aria-label="各品类食材种数"
            >
              <li v-for="row in ingredientChartRows" :key="row.name">
                <span
                  class="plan__chart-swatch"
                  :style="{ backgroundColor: row.color }"
                  aria-hidden="true"
                ></span>
                {{ row.name }} <strong>{{ row.value }} 种</strong>
              </li>
            </ul>
          </ChartCard>
          <ChartCard
            title="计划份数（按烹饪方式）"
            :option="methodOption"
            :height="224"
            :loading="summaryLoading"
            :empty="!methodCounts.length"
            empty-text="本周还没有安排菜谱"
          >
            <!-- 不使用图表也能读到每种做法的实际份数。 -->
            <ul
              v-if="methodCounts.length"
              class="plan__chart-values"
              aria-label="各烹饪方式计划份数"
            >
              <li v-for="row in methodCounts" :key="row.method">
                {{ row.method }} <strong>{{ row.count }} 份</strong>
              </li>
            </ul>
          </ChartCard>
        </div>
      </section>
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

    <!-- 同一详情抽屉处理推荐和计划内菜谱。 -->
    <RecipeDetailDrawer
      v-model="detailVisible"
      :recipe-id="detailRecipeId"
      :show-add-to-plan="showDetailAdd"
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

// 宽屏排餐在左、汇总在右；窄屏按同一阅读顺序自然换行。
.plan__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 29%);
  gap: $spacing-lg;
  align-items: start;
}

// 网格可缩至容器宽度，列本身不被长菜名撑开。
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

// 汇总与网格顶端对齐，避免右栏占用餐格的内部空间。
.plan__summary {
  min-width: 0;
}

// 标题和口径紧邻，不与图表数据争抢主次。
.plan__summary-heading {
  margin-bottom: $spacing-md;
  h2 {
    color: $text-primary;
    font-size: $font-size-lg;
  }
  p {
    margin-top: $spacing-xs;
    color: $text-secondary;
    font-size: $font-size-sm;
  }
}

// 宽屏右栏图表竖排，保持长轴标签的可读宽度。
.plan__summary-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: $spacing-md;
}

// 常驻数值列表在长标签和窄屏下换行。
.plan__chart-values {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm $spacing-md;
  padding: 0;
  margin: 0;
  list-style: none;
  color: $text-regular;
  font-size: $font-size-sm;
}

// 色标只建立与图形的对应关系，品类及数值仍用文字表达。
.plan__chart-swatch {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: $spacing-xs;
  border-radius: 50%;
}

// 数据加载失败时提供就地重试。
.plan__notice {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: $spacing-sm;
  margin-bottom: $spacing-md;
}

// 平板保留桌面餐格；图表移到后面横排，不压缩餐次列。
@media (max-width: $bp-tablet) {
  .plan__body {
    grid-template-columns: minmax(0, 1fr);
  }
  .plan__summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

// 手机断点：显示日视图，两张图保持单列。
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

  .plan__summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
