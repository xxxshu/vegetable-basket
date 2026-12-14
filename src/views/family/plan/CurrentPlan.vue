<script setup>
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Plus } from '@element-plus/icons-vue'

import { addPlanItem, getPlan } from '@/api/plan'
import CookPlanDrawer from '@/components/CookPlanDrawer.vue'
import EmptyState from '@/components/EmptyState.vue'
import RecipeDetailDrawer from '@/components/RecipeDetailDrawer.vue'
import RecipePickerDrawer from '@/components/RecipePickerDrawer.vue'
import { usePlanClock } from '@/composables/usePlanClock'
import { MEAL_LABEL } from '@/utils/constants'
import { getWeekdayLabel } from '@/utils/date'

const router = useRouter()
const { today, weekStart, currentMeal } = usePlanClock()
// 系统餐次只用于初始化和切餐；用户可手动看今天的任意一餐。
const selectedMeal = ref(currentMeal.value)
const dateLabel = computed(() => `${today.value} · ${getWeekdayLabel(today.value)}`)
const items = ref([])
const loading = ref(false)
const failed = ref(false)
const adding = ref(false)
const pickerVisible = ref(false)
const pickerDate = ref('')
const pickerMeal = ref('')
const detailVisible = ref(false)
const detailRecipeId = ref(null)
const cookVisible = ref(false)
const cookItem = ref(null)
// 只让最新的读取请求改页面，避免跨日刷新时被晚到的旧结果覆盖。
let loadId = 0

// 当前餐与整周用同一个数据源；菜谱被删除的项目仍可看到历史状态。
const meals = computed(() =>
  items.value.filter((item) => item.date === today.value && item.mealType === selectedMeal.value),
)
const mealCards = computed(() =>
  meals.value.map((item) => ({
    item,
    state:
      item.cookedServings >= item.servings
        ? '全部已做'
        : `已做 ${item.cookedServings} / ${item.servings} 份`,
    // 份数可追加；曾经做过不等于已全部做完。
    done: item.cookedServings >= item.servings,
  })),
)

/** 拉取当前周；避免跨日时旧请求覆盖新周。 */
async function fetchPlan() {
  const request = ++loadId
  loading.value = true
  failed.value = false
  try {
    const data = await getPlan()
    if (request === loadId) items.value = data.items
  } catch {
    if (request === loadId) failed.value = true
  } finally {
    if (request === loadId) loading.value = false
  }
}

/** 保留成员手选的餐次，直到下一餐或新的一天自动切换。 */
watch([today, currentMeal], ([date, meal], [previous]) => {
  selectedMeal.value = meal
  if (date !== previous) {
    // 上一天打开的用量不能用于新的一天。
    cookVisible.value = false
  }
})
// 打开时先取计划；变日重读，换餐只需过滤当前周的已有数据。
watch(today, fetchPlan, { immediate: true })

/** 打开选菜，锁定点击时的日期和餐次，避免时间切换后把菜排错。 */
function chooseRecipe() {
  pickerDate.value = today.value
  pickerMeal.value = selectedMeal.value
  pickerVisible.value = true
}

/**
 * 提交打开选菜时锁定的格子，后端决定新增或累加已有菜。
 * @param {object} selection 选菜抽屉提交的 recipe 和 servings
 * @returns {Promise<void>} 添加成功后重读计划，失败保留选菜入口
 */
async function addRecipe({ recipe, servings }) {
  if (adding.value) return
  adding.value = true
  try {
    await addPlanItem({
      weekStart: weekStart.value,
      date: pickerDate.value,
      mealType: pickerMeal.value,
      recipeId: recipe.id,
      servings,
    })
    ElMessage.success('已加入计划')
    await fetchPlan()
  } catch {
    // 请求层已展示失败原因；重新读取家庭的最新计划。
    await fetchPlan()
  } finally {
    adding.value = false
  }
}

/** 计划卡进入共享详情抽屉，既有菜谱无需重复加入按钮。 */
function openDetail(item) {
  detailRecipeId.value = item.recipeId
  detailVisible.value = true
}

/** 标记受控来源，文图做法页返回正确的计划子页。 */
function openText(id) {
  detailVisible.value = false
  router.push({ name: 'RecipeText', params: { id }, query: { from: 'plan-current' } })
}

/** 打开当次用量；已做完或失去菜谱引用的项没有扣减入口。 */
function openCooking(item) {
  cookItem.value = item
  cookVisible.value = true
}

/** 立即显示保存结果，再读一遍共享计划以同步他人的改动。 */
function handleCooked(result) {
  const item = items.value.find((row) => row.id === result.id)
  if (item) Object.assign(item, result)
  ElMessage.success('已记录做菜')
  fetchPlan()
}
</script>

<template>
  <section class="current-plan">
    <!-- 今天的日期与添加入口固定在页头，不随餐次切换移动。 -->
    <header class="page-heading">
      <div>
        <h1 class="page-title">当前计划</h1>
        <p class="current-plan__date">{{ dateLabel }}（北京时间）</p>
      </div>
      <div class="page-actions">
        <el-button type="primary" :icon="Plus" :loading="adding" @click="chooseRecipe"
          >添加菜谱</el-button
        >
      </div>
    </header>

    <!-- 手选今日三餐；按钮名称保留清楚的文本。 -->
    <el-radio-group v-model="selectedMeal" class="current-plan__meals" aria-label="选择今天的餐次">
      <el-radio-button v-for="(label, key) in MEAL_LABEL" :key="key" :value="key">{{
        label
      }}</el-radio-button>
    </el-radio-group>

    <!-- 等待、读取失败和真实空餐次分别展示。 -->
    <p v-if="loading && !mealCards.length" class="current-plan__notice" role="status">
      正在读取计划…
    </p>
    <div v-else-if="failed" class="current-plan__notice" role="status">
      <span>暂时无法读取计划。</span>
      <el-button @click="fetchPlan">重试</el-button>
    </div>
    <EmptyState
      v-else-if="!mealCards.length"
      :description="`今天的${MEAL_LABEL[selectedMeal]}还没有安排`"
    />
    <ul v-else class="current-plan__list" :aria-busy="loading">
      <!-- 一道菜一个任务卡，做法与扣减明确分开。 -->
      <li v-for="card in mealCards" :key="card.item.id" class="current-plan__card">
        <img
          v-if="card.item.recipe.cover"
          :src="card.item.recipe.cover"
          class="current-plan__cover"
          alt=""
          loading="lazy"
        />
        <div class="current-plan__body">
          <h2>{{ card.item.recipe.title }}</h2>
          <p :class="{ 'is-done': card.done }">
            {{ card.state }}<span v-if="card.done"> · {{ card.item.servings }} 份</span>
          </p>
        </div>
        <!-- 从删除菜谱恢复不了做法；做完后保留做法入口但不再允许扣库存。 -->
        <div v-if="card.item.recipeId" class="current-plan__actions">
          <el-button
            :aria-label="`查看${card.item.recipe.title}的做法`"
            @click="openDetail(card.item)"
            >查看做法</el-button
          >
          <el-button
            v-if="!card.done"
            type="primary"
            :aria-label="`将${card.item.recipe.title}记为已做`"
            @click="openCooking(card.item)"
            >记为已做</el-button
          >
        </div>
      </li>
    </ul>

    <!-- 抽屉按任务拆分；详情与选菜均延续旧组件。 -->
    <RecipePickerDrawer
      v-model="pickerVisible"
      :date="pickerDate"
      :meal-type="pickerMeal"
      @confirm="addRecipe"
    />
    <RecipeDetailDrawer
      v-model="detailVisible"
      :recipe-id="detailRecipeId"
      :show-add-to-plan="false"
      @open-text="openText"
    />
    <CookPlanDrawer
      v-model="cookVisible"
      :item="cookItem"
      @confirmed="handleCooked"
      @refresh-plan="fetchPlan"
    />
  </section>
</template>

<style scoped lang="scss">
// 日期与页标题成组，辅以明确的时区文字。
.current-plan__date {
  margin-top: $spacing-xs;
  color: $text-regular;
  font-variant-numeric: tabular-nums;
}

// 餐次选择与内容保持一个稳定间距。
.current-plan__meals {
  margin-bottom: $spacing-md;
}

// 状态行与菜谱对齐，交互不依赖加载动画。
.current-plan__notice {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  color: $text-regular;
}

// 重复菜谱使用单列任务行，宽屏保留清晰的对齐边缘。
.current-plan__list {
  display: grid;
  gap: $spacing-sm;
  max-width: 900px;
  padding: 0;
  margin: 0;
  list-style: none;
}

// 操作放在任务行末端；纯文本兜底不使用编造的占位图。
.current-plan__card {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: $spacing-sm $spacing-md;
  padding: $spacing-sm $spacing-md;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
  background-color: $bg-white;
}

// 固定真实菜谱缩略图的位置，图片加载时不挤动动作。
.current-plan__cover {
  width: 80px;
  height: 64px;
  flex-shrink: 0;
  border-radius: $radius-sm;
  object-fit: cover;
}

// 长菜名换行；已做状态保留文字而不靠颜色识别。
.current-plan__body {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;

  h2 {
    font-size: $font-size-md;
  }
  p {
    margin-top: $spacing-xs;
    color: $text-secondary;
    font-size: $font-size-sm;
  }
  .is-done {
    color: $color-primary-dark;
  }
}

// 任务动作可横排也可换行，避免第三方组件默认左间距干扰对齐。
.current-plan__actions {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;

  :deep(.el-button) {
    margin-left: 0;
  }
}

// 手机保留完整菜名和两侧操作，不让图片挤压点击区。
@media (max-width: $bp-mobile) {
  .current-plan__actions {
    flex-basis: 100%;
    justify-content: flex-end;
  }
}
</style>
