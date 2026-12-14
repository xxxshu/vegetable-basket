<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ArrowRight, Plus } from '@element-plus/icons-vue'

import { getCategories } from '@/api/dict'
import {
  createPantryItem,
  deletePantryItem,
  getPantry,
  getPantryStorageAdvice,
  updatePantryItem,
} from '@/api/pantry'
import EmptyState from '@/components/EmptyState.vue'
import { useDebounce } from '@/composables/useDebounce'
import { STORAGE_METHODS, UNITS } from '@/utils/constants'
import { getBeijingDate } from '@/utils/date'
import { FOOD_CATEGORY_DISPLAY_ORDER, FOOD_CATEGORY_FALLBACK_NAMES } from '@/utils/foodCategory'

// 临期阈值影响界面分组，不会改变接口计算的到期日期。
const EXPIRY_SOON_DAYS = 3
const items = ref([])
const categoryNames = ref({})
const viewMode = ref('category')
const loading = ref(true)
const failed = ref(false)
const formRef = ref(null)
const advice = ref(null)
const adviceState = ref('idle')
// id 为空是新增，有 ID 是编辑既有批次；form 只存草稿，提交成功后重读列表。
const drawer = reactive({ visible: false, id: null, busy: false, legacy: false, form: {} })
const title = computed(() => (drawer.id === null ? '添加食材' : '编辑食材'))
const formRules = {
  name: [{ required: true, whitespace: true, message: '请输入食材名称', trigger: 'blur' }],
  amount: [{ required: true, message: '请输入数量', trigger: 'change' }],
  storageMethod: [{ required: true, message: '请选择存放方式', trigger: 'change' }],
  boughtAt: [{ required: true, message: '请选择入库日期', trigger: 'change' }],
}

/** 将批次状态与日期来源一起转为清晰的行文案，不把空天数当成 0。 */
const rows = computed(() =>
  items.value.map((item) => {
    // 无有效日期独立处理；有日期再判断逾期与临期。
    const days = item.daysLeft
    let status = '未设置'
    let tone = 'info'
    if (days !== null) {
      if (days < 0) {
        status = `已过期 ${-days} 天`
        tone = 'danger'
      } else if (days === 0) {
        status = '今天到期'
        tone = 'warning'
      } else if (days <= EXPIRY_SOON_DAYS) {
        status = `临期 · 剩 ${days} 天`
        tone = 'warning'
      } else {
        status = `剩 ${days} 天`
        tone = 'success'
      }
    }
    // 包装日期和建议日期均出现于详情，但列表只显示生效来源。
    const source = item.expirySource === 'package' ? '包装到期' : '建议食用'
    return {
      ...item,
      tone,
      status,
      dateText: item.effectiveExpiresAt ? `${source} ${item.effectiveExpiresAt}` : '到期日期未设置',
      storageText: STORAGE_METHODS[item.storageMethod] || '存放方式未确认',
    }
  }),
)

/** 两种视图共享行模板，分组不改变接口给出的到期顺序。 */
const cards = computed(() => {
  // 沿用原分类顺序，只显示有食材批次的分类。
  if (viewMode.value === 'category')
    return FOOD_CATEGORY_DISPLAY_ORDER.map((id) => ({
      key: `category-${id}`,
      title: categoryNames.value[id] || FOOD_CATEGORY_FALLBACK_NAMES[id],
      items: rows.value.filter((item) => item.categoryId === id),
    })).filter((panel) => panel.items.length > 0)
  // 未设置归其自己的分组，不参与天数比较。
  return [
    {
      key: 'soon',
      title: '优先食用',
      subtitle: '3 天内（含已过期）',
      items: rows.value.filter(
        (item) => item.daysLeft !== null && item.daysLeft <= EXPIRY_SOON_DAYS,
      ),
      emptyText: '暂无需要优先食用的食材',
    },
    {
      key: 'later',
      title: '稍后食用',
      subtitle: '超过 3 天',
      items: rows.value.filter((item) => item.daysLeft > EXPIRY_SOON_DAYS),
      emptyText: '暂无稍后食用的食材',
    },
    {
      key: 'unknown',
      title: '日期未设置',
      items: rows.value.filter((item) => item.daysLeft === null),
      emptyText: '暂无日期未设置的食材',
    },
  ]
})

const expandedKeys = ref(cards.value.map((panel) => panel.key))
/** 同步展开状态，参数为当前和上次的卡片。无返回值，只更新展开的卡片键。 */
watch(cards, (current, previous) => {
  // 首次加载、添加新分类或切换视图时展开新卡片，保留已有卡片的折叠选择。
  expandedKeys.value = current
    .filter(
      ({ key }) => expandedKeys.value.includes(key) || !previous.some((panel) => panel.key === key),
    )
    .map(({ key }) => key)
})

/** 拉取列表；失败与空冰箱是两个状态，保留明确的重试入口。 */
async function loadData() {
  loading.value = true
  failed.value = false
  try {
    // 分类字典失败时仍可用本地标题显示真实库存。
    const [list, categories] = await Promise.all([
      getPantry(),
      getCategories({ type: 'ingredient' }).catch(() => []),
    ])
    items.value = list
    categoryNames.value = Object.fromEntries(categories.map(({ id, name }) => [id, name]))
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

/** 新增只预填冷藏和北京当天，留空包装日期。 */
function openCreate() {
  drawer.id = null
  drawer.legacy = false
  drawer.form = {
    name: '',
    amount: 1,
    unit: 'g',
    storageMethod: 'chilled',
    boughtAt: getBeijingDate(),
    packageExpiresAt: null,
  }
  drawer.visible = true
}

/**
 * 回填一个批次的表单；旧库存的存放方式不猜。
 * @param {object} row 用户选中的批次及有效日期状态
 * @returns {void} 打开编辑抽屉，不写库存
 */
function openEdit(row) {
  drawer.id = row.id
  drawer.legacy = row.hasLegacyExpiry && !row.storageMethod
  drawer.form = {
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    storageMethod: row.storageMethod,
    boughtAt: row.boughtAt,
    packageExpiresAt: row.packageExpiresAt,
  }
  drawer.visible = true
}

/** 防抖预览：只有最新表单的响应可以更新建议。 */
const preview = useDebounce(async (params, isCurrent) => {
  try {
    // 慢请求可能在用户切换批次或关闭之后返回。
    const result = await getPantryStorageAdvice(params)
    if (isCurrent()) {
      advice.value = result
      adviceState.value = 'ready'
    }
  } catch {
    // 建议请求失败不锁住原表单；保存仍由后端重新算参考日期。
    if (isCurrent()) adviceState.value = 'failed'
  }
})

watch(
  () => [drawer.visible, drawer.form.name, drawer.form.storageMethod, drawer.form.boughtAt],
  ([visible, name, storageMethod, boughtAt], _, onCleanup) => {
    let active = true
    // 清理旧建议和排队请求；已经发出的旧响应会被 active 丢弃。
    advice.value = null
    adviceState.value = 'idle'
    onCleanup(() => {
      active = false
      preview.cancel()
    })
    // 抽屉关闭或日期等关键输入不完整时不查询；无需等请求来校验明显不合法的预览。
    if (!visible || !name?.trim() || !storageMethod || !boughtAt || boughtAt > getBeijingDate())
      return
    adviceState.value = 'loading'
    preview.run({ name: name.trim(), storageMethod, boughtAt }, () => active)
  },
)

/** 保存当前表单，成功后重新拉批次与日期；没有包装日期时显式传 null。 */
async function save() {
  if (drawer.busy) return
  drawer.busy = true
  try {
    // 校验和提交占用同一忙碌态，防止双击重复新增。
    if (!(await formRef.value?.validate().catch(() => false))) return
    const { name, ...fields } = drawer.form
    const payload = { ...fields, packageExpiresAt: fields.packageExpiresAt || null }
    // 新增可由后端并入相容批次；编辑只更新当前 ID，不重新归并。
    const creating = drawer.id === null
    const saved = creating
      ? await createPantryItem({ ...payload, name: name.trim() })
      : await updatePantryItem(drawer.id, payload)
    ElMessage.success(
      creating
        ? saved.merged
          ? '已合并到同一批次'
          : `已添加至「${saved.categoryName}」`
        : '已保存',
    )
    drawer.visible = false
    await loadData()
  } catch {
    // 请求层负责错误提示，保留表单便于改正。
  } finally {
    drawer.busy = false
  }
}

/** 二次确认后仅移除当前批次，取消时保持原抽屉。 */
async function removeItem() {
  if (drawer.busy || drawer.id === null) return
  drawer.busy = true
  try {
    await ElMessageBox.confirm(`删除「${drawer.form.name}」的这一个批次？`, '删除食材', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await deletePantryItem(drawer.id)
    ElMessage.success('已删除')
    drawer.visible = false
    await loadData()
  } catch {
    // 确认取消或请求失败时均保留原批次与表单。
  } finally {
    drawer.busy = false
  }
}

// 冰箱列表每次进入重新读，因为采购入库和做菜扣减也会改变批次。
onMounted(loadData)
</script>

<template>
  <!-- 冰箱保留原有分类／临期入口，添加始终可达。 -->
  <section class="pantry-page">
    <header class="page-heading">
      <h1 class="page-title">冰箱</h1>
      <div class="page-actions">
        <el-radio-group v-model="viewMode" size="small" aria-label="冰箱分组方式">
          <el-radio-button value="category">按分类</el-radio-button>
          <el-radio-button value="expiry">按临期</el-radio-button>
        </el-radio-group>
        <el-button type="primary" :icon="Plus" @click="openCreate">添加食材</el-button>
      </div>
    </header>

    <!-- 加载、失败与空态分开呈现。 -->
    <el-skeleton v-if="loading" animated :rows="4" />
    <EmptyState
      v-else-if="failed"
      description="冰箱加载失败"
      action-text="重试"
      @action="loadData"
    />
    <EmptyState
      v-else-if="!items.length"
      description="冰箱还没有食材"
      action-text="添加食材"
      @action="openCreate"
    />
    <el-collapse v-else v-model="expandedKeys" class="pantry-groups">
      <!-- 每组可独立折叠，临期视图的空分组保留提示。 -->
      <el-collapse-item v-for="panel in cards" :key="panel.key" :name="panel.key">
        <template #title>
          <span class="panel-heading">
            <strong>{{ panel.title }}</strong>
            <small v-if="panel.subtitle">{{ panel.subtitle }}</small>
            <small class="panel-count">{{ panel.items.length }} 项</small>
          </span>
        </template>
        <p v-if="!panel.items.length" class="panel-empty">{{ panel.emptyText }}</p>
        <ul v-else class="batch-list">
          <!-- 整行是原生按钮，键盘可打开；不在行内放编辑、删除按钮。 -->
          <li v-for="row in panel.items" :key="row.id">
            <button type="button" class="batch-row" aria-haspopup="dialog" @click="openEdit(row)">
              <span class="batch-name">{{ row.name }}</span>
              <span class="batch-amount">{{ row.display }}</span>
              <el-icon class="batch-arrow" aria-hidden="true"><ArrowRight /></el-icon>
              <span class="batch-meta">
                <strong class="batch-status" :class="`batch-status--${row.tone}`">{{
                  row.status
                }}</strong>
                <span>{{ row.storageText }}</span>
                <span v-if="row.effectiveExpiresAt">{{ row.dateText }}</span>
              </span>
            </button>
          </li>
        </ul>
      </el-collapse-item>
    </el-collapse>

    <!-- 一个底部抽屉承载创建和编辑，内容区滚动而操作按钮固定可达。 -->
    <el-drawer
      v-model="drawer.visible"
      :title="title"
      direction="btt"
      size="min(90%, 690px)"
      append-to-body
      class="pantry-drawer"
      destroy-on-close
      :close-on-click-modal="!drawer.busy"
      :close-on-press-escape="!drawer.busy"
      :show-close="!drawer.busy"
    >
      <el-form
        ref="formRef"
        :model="drawer.form"
        :rules="formRules"
        label-position="top"
        :disabled="drawer.busy"
        @submit.prevent="save"
      >
        <!-- 已存在批次的食材身份不能在编辑时被替换。 -->
        <el-form-item label="食材名称" prop="name">
          <el-input
            v-model="drawer.form.name"
            :readonly="drawer.id !== null"
            maxlength="20"
            placeholder="例如：苹果"
          />
        </el-form-item>
        <!-- 数量与单位配对；各自有可见标签且单位不能隐式换算。 -->
        <div class="pantry-form-pair">
          <el-form-item label="数量" prop="amount">
            <el-input-number
              v-model="drawer.form.amount"
              :min="1"
              :max="4294967295"
              :precision="0"
              controls-position="right"
            />
          </el-form-item>
          <el-form-item label="单位" prop="unit">
            <el-select v-model="drawer.form.unit">
              <el-option v-for="unit in UNITS" :key="unit" :label="unit" :value="unit" />
            </el-select>
          </el-form-item>
        </div>
        <!-- 不知道旧存放方式时，明确保留未确认而不是默认推断。 -->
        <el-form-item label="存放方式" prop="storageMethod">
          <el-radio-group v-model="drawer.form.storageMethod" aria-label="存放方式">
            <el-radio-button
              v-for="(label, method) in STORAGE_METHODS"
              :key="method"
              :value="method"
              >{{ label }}</el-radio-button
            >
          </el-radio-group>
          <p v-if="drawer.legacy" class="form-note">
            旧记录的到期来源未确认。请选择实际存放方式，并按包装重新确认日期。
          </p>
        </el-form-item>
        <!-- 日期控件按本地日历输入，提交 YYYY-MM-DD，不向用户索要生产日期。 -->
        <div class="pantry-form-pair pantry-form-pair--dates">
          <el-form-item label="入库日期" prop="boughtAt">
            <el-date-picker
              v-model="drawer.form.boughtAt"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="选择日期"
              :clearable="false"
            />
          </el-form-item>
          <el-form-item label="包装到期日（选填）" prop="packageExpiresAt">
            <el-date-picker
              v-model="drawer.form.packageExpiresAt"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="未设置"
            />
          </el-form-item>
        </div>
        <!-- 建议和包装日期始终分开；无定量依据不显示日期。 -->
        <section class="storage-advice" aria-live="polite" aria-label="存放建议">
          <h3>存放建议</h3>
          <p v-if="adviceState === 'loading'">正在核对存放建议…</p>
          <p v-else-if="adviceState === 'failed'">暂时无法加载存放建议。</p>
          <template v-else-if="advice">
            <p>{{ advice.text }}</p>
            <p v-if="advice.note" class="form-note">{{ advice.note }}</p>
            <p v-if="advice.suggestedAt">
              建议食用日期：<strong>{{ advice.suggestedAt }}</strong>
            </p>
            <p v-if="advice.ruleSource" class="form-note">
              FoodKeeper v128 · {{ advice.state }}。仅供存放参考，以包装标注为准。
            </p>
          </template>
          <p v-else class="form-note">待确认食材名称、实际存放方式和入库日期。</p>
        </section>
      </el-form>
      <!-- 单列移动端也能触及保存；破坏性操作独立在左侧。 -->
      <template #footer>
        <div class="drawer-actions">
          <el-button
            v-if="drawer.id !== null"
            type="danger"
            plain
            :disabled="drawer.busy"
            @click="removeItem"
            >删除</el-button
          >
          <el-button type="primary" :loading="drawer.busy" @click="save">{{
            drawer.id === null ? '加入冰箱' : '保存'
          }}</el-button>
        </div>
      </template>
    </el-drawer>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

// 分类面板沿用任务页的白底与等边距，避免最后一行被拉长。
.pantry-groups {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: $spacing-md;
  border: 0;
}

// 面板只有一个外框，内部通过细分隔线组织信息。
.pantry-groups :deep(.el-collapse-item) {
  overflow: hidden;
  border: 4px solid $border-color-light;
  border-radius: $radius-md;
  background: $bg-white;
}

// 与条目保持相同的水平边缘。
.pantry-groups :deep(.el-collapse-item__header) {
  padding: 0 $spacing-md;
}

// 内边距由条目本身负责，空分组也遵循同一基线。
.pantry-groups :deep(.el-collapse-item__content) {
  padding-bottom: 0;
}

// 标题占据箭头左侧空间，计数靠右，辅助信息允许换行。
.panel-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  flex: 1;
  gap: 0 $spacing-sm;
  padding-right: $spacing-sm;
}

// 副标题和计数服从标题层级，但保留可读对比。
.panel-heading small,
.panel-empty {
  color: $text-secondary;
}

// 计数贴近展开指示，不挤压标题。
.panel-count {
  margin-left: auto;
}

// 临期分组为空时，提示该区间暂无食材。
.panel-empty {
  padding: $spacing-sm $spacing-md;
}

// 批次用信息行排列，不引入嵌套卡片或项目符号。
.batch-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

// 只给相邻批次加分界，保持整行可点。
.batch-list li + li {
  border-top: 1px solid $border-color-light;
}

// 两行网格让名称、数量和右箭头在批次间对齐。
.batch-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: $spacing-xs $spacing-sm;
  width: 100%;
  padding: $spacing-sm $spacing-md;
  border: 0;
  background: $bg-white;
  color: $text-primary;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: 0.3s all;
}

// 点击反馈和键盘焦点作用于整条记录。
.batch-row:hover {
  background: $bg-page;
}
// 键盘焦点画在行内，避免被卡片的 overflow 截断。
.batch-row:focus-visible {
  outline: 2px solid $color-primary;
  outline-offset: -3px;
}

// 长食材名换行，数量仍完整靠右显示。
.batch-name {
  font-weight: 600;
  overflow-wrap: anywhere;
}
// 数量与单位必须在同一行，优先让食材名换行。
.batch-amount {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
// 次级箭头只提示整行可以打开批次表单。
.batch-arrow {
  color: $text-secondary;
}

// 日期来源和实际存放方式在窄屏可换行且不会撑出面板。
.batch-meta {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-xs $spacing-sm;
  align-items: center;
  color: $text-secondary;
  font-size: $font-size-xs;
}

// Teleport 后仍明确限定到冰箱底部抽屉，桌面居中、手机全宽。
:global(.pantry-drawer.el-drawer) {
  width: min(100%, 560px);
  margin: 0 auto;
}

// 覆盖组件默认标题间距，给窄屏表单和建议区腾出首屏空间。
:global(.pantry-drawer .el-drawer__header) {
  margin-bottom: 0;
}

// 临期与逾期有显式文字和语义色，不依赖标签主题的透明背景。
.batch-status {
  font-weight: 600;
}
// 即将到期用提醒色，和真正逾期区分。
.batch-status--warning {
  color: $color-accent;
}
// 逾期项突出显示，同时保留明确文字。
.batch-status--danger {
  color: $color-danger;
}

// 表单两字段等宽，保持日期以及数字不越界。
.pantry-form-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: $spacing-sm;
}
// 清除组件预设宽度，让数量和日期输入对齐网格。
.pantry-form-pair :deep(.el-input-number),
.pantry-form-pair :deep(.el-date-editor) {
  width: 100%;
}

// 参考信息和表单分组，不使用强警示色暗示安全承诺。
.storage-advice {
  padding: $spacing-sm $spacing-md;
  border: 1px solid $border-color-light;
  border-radius: $radius-sm;
  background: $bg-page;
  color: $text-regular;
}
// 标题先交代建议类型，再展示时长和来源说明。
.storage-advice h3 {
  margin-bottom: $spacing-xs;
  font-size: $font-size-base;
  color: $text-primary;
}
// 分隔参考时长和附加说明，单段没有多余留白。
.storage-advice p + p {
  margin-top: $spacing-xs;
}
// 包装日期及建议口径是辅助信息，长句在手机上换行。
.form-note {
  color: $text-secondary;
  font-size: $font-size-xs;
  line-height: 1.5;
}

// 保存贴右，删除只在编辑时出现且与保存分开。
.drawer-actions {
  display: flex;
  gap: $spacing-sm;
}
// 主要动作与删除分居两侧，避免窄屏误触。
.drawer-actions .el-button--primary {
  margin-left: auto;
  min-width: 110px;
}

// 平板限制为两栏，避免每个批次的信息区过窄。
@media (max-width: $bp-tablet) {
  // 中等宽度留足每组两行内容的空间。
  .pantry-groups {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

// 手机优先给批次信息和日期控件完整行宽。
@media (max-width: $bp-mobile) {
  // 手机用一列；日期上下排确保中文标签和完整日期可读。
  .pantry-groups {
    grid-template-columns: 1fr;
    gap: $spacing-sm;
  }
  // 日期编辑器需要完整宽度，避免输入文本和尾部图标重叠。
  .pantry-form-pair--dates {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
