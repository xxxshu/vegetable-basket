<!--
  加入本周计划弹窗（R3 抽取自 RecommendDrawer，供菜谱详情抽屉与 R4 智能配菜复用）
  - 打开时拉取本周计划，默认填入「本周第一个空餐次」
  - 表单：日期 / 餐次 / 份数；确认后调用 addPlanItem
  - 成功 emit('added', 新计划项)，调用方可刷新自己的数据
-->
<script setup>
import { computed, reactive, ref, watch } from 'vue'

import { addPlanItem, getPlan } from '@/api/plan'
import { MEAL_LABEL } from '@/utils/constants'
import { getBeijingDate, getWeekDates, getWeekdayLabel, getWeekStart } from '@/utils/date'

const props = defineProps({
  // 弹窗显隐（v-model）
  modelValue: { type: Boolean, default: false },
  // 要加入计划的菜谱（摘要或详情均可，至少含 id/title）
  recipe: { type: Object, default: null },
  // 智能配菜按真实成员人数预填，其他菜谱入口沿用现有份数。
  useFamilyServings: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'added'])

// v-model 包装：内部关闭时通知父组件
const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

// 当前周（周一日期）：加入计划都落到本周
const today = ref(getBeijingDate())
const weekStart = ref(getWeekStart(today.value))
// 本周已排计划项：用于计算"第一个空餐次"
const planItems = ref([])
const loading = ref(false)
const submitting = ref(false)
// 表单：日期 / 餐次 / 份数
const form = reactive({ date: '', mealType: 'dinner', servings: 2 })

// 餐次选项：从常量生成 [{ value, label }]
const MEAL_OPTIONS = Object.entries(MEAL_LABEL).map(([value, label]) => ({ value, label }))
// 一周固定 7 天 × 3 餐
const PLAN_MEAL_TYPES = ['breakfast', 'lunch', 'dinner']

// 本周 7 天：[{ date, weekday, disabled }]；R4 起过去日期只展示不可选
const weekDays = computed(() =>
  getWeekDates(weekStart.value).map((date) => ({
    date,
    weekday: getWeekdayLabel(date),
    disabled: date < today.value,
  })),
)

// 本周所有空餐次（某天某餐还没有任何菜）；只从今天起算，避免默认落到过去
const emptySlots = computed(() => {
  const used = new Set(planItems.value.map((item) => `${item.date}_${item.mealType}`))
  const slots = []
  weekDays.value.forEach((day) => {
    if (day.disabled) return
    PLAN_MEAL_TYPES.forEach((mealType) => {
      if (!used.has(`${day.date}_${mealType}`)) slots.push({ date: day.date, mealType })
    })
  })
  return slots
})

/**
 * 打开弹窗时准备数据：拉本周计划 → 计算默认空餐次 → 重置表单
 * 副作用：更新 loading / planItems / form
 */
async function prepare() {
  loading.value = true
  // 获取计划失败或从普通菜谱打开时保留原有的 2 份默认值。
  let defaultServings = 2
  try {
    // 弹窗可能跨天保留；打开时按北京时间重算可选日期。
    today.value = getBeijingDate()
    weekStart.value = getWeekStart(today.value)
    const plan = await getPlan({ weekStart: weekStart.value })
    planItems.value = plan.items
    // 只设置初始值，用户仍可按需要修改份数。
    if (props.useFamilyServings && plan.memberCount > 0) {
      defaultServings = plan.memberCount
    }
  } catch {
    // 失败提示由请求层统一弹出；这里保留空计划，用户仍可手动选日期
    planItems.value = []
  } finally {
    // 默认落点：今天及以后第一个空餐次；本周已无可排日期时退回最后一个可用日期晚餐
    const fallbackDay = weekDays.value.find((day) => !day.disabled)
    const slot = emptySlots.value[0] || {
      date: fallbackDay?.date || weekDays.value[0]?.date || '',
      mealType: 'dinner',
    }
    form.date = slot.date
    form.mealType = slot.mealType
    form.servings = defaultServings
    loading.value = false
  }
}

// 打开时准备数据（只监听开/关，避免弹窗关闭过程中重复请求）
watch(
  () => props.modelValue,
  (open) => {
    if (open) prepare()
  },
)

/**
 * 确认加入计划
 * 副作用：调用 addPlanItem；成功后提示、关闭弹窗、emit('added')
 */
async function handleConfirm() {
  if (!props.recipe?.id) return
  submitting.value = true
  try {
    const addedItem = await addPlanItem({
      weekStart: weekStart.value,
      date: form.date,
      mealType: form.mealType,
      recipeId: props.recipe.id,
      servings: form.servings,
    })
    ElMessage.success(
      `已把「${props.recipe.title}」加入 ${form.date.slice(5)} ${MEAL_LABEL[form.mealType]}`,
    )
    visible.value = false
    emit('added', addedItem)
  } catch {
    // 失败提示由请求层统一弹出
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <!-- 加入计划弹窗：宽度在手机上自适应（min 保证窄屏不溢出） -->
  <el-dialog
    v-model="visible"
    title="加入本周计划"
    width="min(460px, 92vw)"
    append-to-body
    :close-on-click-modal="false"
  >
    <p class="add-plan__selected">已选：{{ recipe?.title || '-' }}</p>
    <el-form v-loading="loading" label-width="72px">
      <el-form-item label="日期">
        <el-select v-model="form.date" class="add-plan__field">
          <el-option
            v-for="day in weekDays"
            :key="day.date"
            :label="`${day.weekday} ${day.date.slice(5)}`"
            :value="day.date"
            :disabled="day.disabled"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="餐次">
        <el-select v-model="form.mealType" class="add-plan__field">
          <el-option
            v-for="option in MEAL_OPTIONS"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="份数">
        <el-input-number v-model="form.servings" :min="1" :max="10" />
      </el-form-item>
    </el-form>
    <p class="add-plan__hint">默认填入本周第一个空餐次；加入后可在「一周计划」继续调整。</p>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="handleConfirm">确定加入</el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
// 已选菜谱名：和弹窗表单区分开
.add-plan__selected {
  margin-bottom: $spacing-md;
  font-size: $font-size-base;
  color: $text-primary;
}

// 下拉占满整行
.add-plan__field {
  width: 100%;
}

// 默认落点说明：小字弱化
.add-plan__hint {
  font-size: $font-size-xs;
  color: $text-secondary;
}
</style>
