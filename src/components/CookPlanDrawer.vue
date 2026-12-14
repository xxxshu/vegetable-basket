<script setup>
import { computed, ref, watch } from 'vue'

import { confirmCooking, getCookingDraft } from '@/api/plan'

const props = defineProps({
  // 当前计划卡片传入已选中的计划项，不让用户在抽屉里切换菜谱。
  item: { type: Object, default: null },
})
const visible = defineModel({ type: Boolean, default: false })
const emit = defineEmits(['confirmed', 'refresh-plan'])

// draft 持有服务端快照和版本，rows 是用户可改的副本，不修改父页计划项。
const draft = ref(null)
const rows = ref([])
const loading = ref(false)
const loadFailed = ref(false)
const submitFailed = ref(false)
const saving = ref(false)
let requestId = 0

/**
 * 检查本地输入；未知用量不能留空，但明确填 0 表示不扣。
 * @param {object} row 主料草稿，含实际用量和快照可用量
 * @returns {boolean} 是否是快照范围内的非负整数；不访问后端
 */
function isValid(row) {
  return Number.isSafeInteger(row.amount) && row.amount >= 0 && row.amount <= row.available
}

const canSave = computed(() => draft.value && rows.value.every(isValid) && !loading.value)

/** 读取当前未做份数与可扣库存；请求晚于关闭抽屉时不再写入表单。 */
async function loadDraft() {
  const id = props.item?.id
  if (!id) return
  // 重新打开或切换项目后递增序号，只更新当前抽屉的结果和加载状态。
  const request = ++requestId
  loading.value = true
  loadFailed.value = false
  submitFailed.value = false
  draft.value = null
  try {
    const data = await getCookingDraft(id)
    if (request !== requestId) return
    // 未知用量留空；建议用量大于库存时原样保留，让成员明确输入实际使用量。
    rows.value = data.rows.map((row) => ({ ...row, amount: row.suggestedAmount ?? undefined }))
    draft.value = data
  } catch {
    if (request === requestId) loadFailed.value = true
  } finally {
    if (request === requestId) loading.value = false
  }
}

/** 保存当次用量，成功通知父页刷新；失败保留输入和重新读取入口。 */
async function save() {
  if (!canSave.value || saving.value) return
  saving.value = true
  submitFailed.value = false
  try {
    const data = await confirmCooking(props.item.id, {
      // 版本和真实用量是提交依据，建议用量与可用库存不需要客户端传回。
      version: draft.value.version,
      rows: rows.value.map(({ key, unit, amount }) => ({ key, unit, amount })),
    })
    visible.value = false
    emit('confirmed', data)
  } catch {
    submitFailed.value = true
    emit('refresh-plan')
  } finally {
    saving.value = false
  }
}

/** 按打开的计划项装载；关闭后使未完成的旧请求失效。 */
watch([visible, () => props.item?.id], ([open]) => {
  if (open) loadDraft()
  else requestId += 1
})
</script>

<template>
  <!-- 延续冰箱底部抽屉的行为：表单可滚动，确认区始终可达。 -->
  <el-drawer
    v-model="visible"
    title="确认这次的食材用量"
    direction="btt"
    size="auto"
    append-to-body
    class="cook-plan-drawer"
    :close-on-click-modal="!saving"
    :close-on-press-escape="!saving"
    :show-close="!saving"
  >
    <!-- 菜名和本次份数说明本次操作范围，不包含以前已经做过的份数。 -->
    <div class="cook-plan__content" :aria-busy="loading">
      <p class="cook-plan__subtitle">
        {{ item?.recipe.title }}<span v-if="draft"> · 本次 {{ draft.pendingServings }} 份</span>
      </p>
      <p v-if="loading" role="status">正在读取可用库存…</p>
      <div v-else-if="loadFailed" class="cook-plan__error" role="status">
        <span>未能读取用量，或计划已更新。</span>
        <el-button @click="loadDraft">重新读取</el-button>
      </div>
      <template v-else-if="draft">
        <!-- 仅有可靠主料才列用量；没有主料仍可登记这次做菜。 -->
        <p v-if="!rows.length" class="cook-plan__note">
          这道菜没有可确认的主要食材，将只记录已做份数。
        </p>
        <ul v-else class="cook-plan__rows">
          <li v-for="(row, index) in rows" :key="row.key" class="cook-plan__row">
            <!-- 库存数字与用量输入相邻；异常也以文字标出。 -->
            <div class="cook-plan__info">
              <label :for="`cook-amount-${index}`">{{ row.name }}</label>
              <span class="cook-plan__note">可用 {{ row.available }} {{ row.unit }}</span>
              <span v-if="row.incompatible" class="cook-plan__note">库存中有不可换算的单位</span>
              <span v-if="row.amount == null" class="cook-plan__note">请填实际用量，可填 0</span>
              <span v-else-if="!isValid(row)" class="cook-plan__warning"
                >超出可用库存，请调整或填 0</span
              >
            </div>
            <!-- 不向下截断建议值，给家庭一个明确调整库存不足的机会。 -->
            <div class="cook-plan__amount">
              <el-input-number
                :id="`cook-amount-${index}`"
                v-model="row.amount"
                :min="0"
                :precision="0"
                :controls="false"
                :disabled="saving"
                :aria-invalid="!isValid(row)"
                placeholder="用量"
              />
              <span aria-hidden="true">{{ row.unit }}</span>
            </div>
          </li>
        </ul>
        <!-- 保存失败可重读库存，不把旧库存默认为已扣成功。 -->
        <div v-if="submitFailed" class="cook-plan__error" role="status">
          <span>尚未确认成功，重新读取可用库存后再试。</span>
          <el-button @click="loadDraft">重新读取</el-button>
        </div>
      </template>
    </div>
    <!-- 主动作固定在底部，取消不会触发写入。 -->
    <template #footer>
      <div class="cook-plan__actions">
        <el-button :disabled="saving" @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!canSave" @click="save">
          确认并记为已做
        </el-button>
      </div>
    </template>
  </el-drawer>
</template>

<style scoped lang="scss">
// Teleport 后仍限定为单一任务抽屉，宽屏居中，手机占满可用宽度。
:global(.cook-plan-drawer.el-drawer) {
  inset-inline: 0;
  width: min(100%, 640px);
  max-height: 90%;
  margin-inline: auto;
}

// 表单可以独立滚动，避免长食材名单把确认区推到屏幕下方。
:global(.cook-plan-drawer .el-drawer__body) {
  overflow: auto;
}

// 菜谱上下文和输入行按同一左右边缘排列。
.cook-plan__content {
  display: grid;
  gap: $spacing-md;
}

// 区分菜名和标题，不再嵌套面板。
.cook-plan__subtitle {
  color: $text-primary;
  font-weight: 600;
  overflow-wrap: anywhere;
}

// 食材靠分隔线建立分组，数量列在同一个位置。
.cook-plan__rows {
  padding: 0;
  margin: 0;
  list-style: none;
  border-top: 1px solid $border-color-light;
}

// 长名称可换行，数量输入不随内容收缩。
.cook-plan__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: $spacing-sm;
  padding-block: $spacing-sm;
  border-bottom: 1px solid $border-color-light;
}

// 可用量与不兼容说明共用标签的阅读起点。
.cook-plan__info {
  display: grid;
  gap: $spacing-xs;
  overflow-wrap: anywhere;
}

// 数字统一等宽，单位独立占位，避免移动端跳动。
.cook-plan__amount {
  display: grid;
  grid-template-columns: 76px 24px;
  align-items: center;
  gap: $spacing-xs;
  font-variant-numeric: tabular-nums;

  :deep(.el-input-number) {
    width: 100%;
  }
}

// 库存缺项不模仿错误配色；仅超过可用量时突出提醒。
.cook-plan__note,
.cook-plan__warning {
  color: $text-secondary;
  font-size: $font-size-sm;
}

// 不依赖红色判断问题，提示明确给出恢复方法。
.cook-plan__warning {
  color: $color-danger;
}

// 失败提示和恢复操作保持在同一组，手机窄屏允许换行。
.cook-plan__error,
.cook-plan__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: $spacing-sm;
}

// 给主操作优先级，使用原生安全区留白。
.cook-plan__actions {
  justify-content: flex-end;
  padding-bottom: env(safe-area-inset-bottom);

  :deep(.el-button) {
    margin-left: 0;
  }
}
</style>
