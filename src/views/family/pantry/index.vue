<!--
  冰箱（R6 重构；R6 整改：更名 + 折叠面板 + 不管理调味类）
  - 双视图：按分类（7 个品类折叠面板，默认全部展开）/ 按临期（优先食用 ≤3 天、稍后食用 >3 天）
  - 手动添加 / 编辑：名称 + 数量 + 单位（g/ml/个）+ 购买日 + 到期日；保存后按名称自动归入 7 个品类
  - 冰箱只记录「家里有什么」，不参与采购清单抵扣；调味类食材不纳入冰箱（常备调料在家庭设置维护）
  - 数据来自后端 /pantry 数组接口：一次取全量，前端按品类/临期自己分组渲染折叠面板
-->
<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { Delete, EditPen } from '@element-plus/icons-vue'

import { getCategories } from '@/api/dict'
import { createPantryItem, deletePantryItem, getPantry, updatePantryItem } from '@/api/pantry'
import EmptyState from '@/components/EmptyState.vue'
import { addDays, formatDate } from '@/utils/date'
import { FOOD_CATEGORY_DISPLAY_ORDER, FOOD_CATEGORY_FALLBACK_NAMES } from '@/utils/foodCategory'

// 冰箱单位：与后端校验保持一致；冰箱不参与采购换算，只保留三种常用单位
const UNIT_OPTIONS = ['g', 'ml', '个']
// 临期阈值：剩余 ≤3 天归入「优先食用」（含已过期/今天到期），与 S9 旧口径一致
const EXPIRY_SOON_DAYS = 3
// 手动添加时到期日默认顺延 7 天，用户仍可手动改
const DEFAULT_SHELF_LIFE_DAYS = 7

// 全量冰箱数据：7 个分类面板一次取回，前端自己分组，不再走 ProTable 分页
const items = ref([])
// 分类字典（type=ingredient）：面板标题优先用接口名称，管理端改名后这里跟着变
const categoryNameMap = ref({})
// 视图切换：category=按分类（默认），expiry=按临期
const viewMode = ref('category')
// 首屏加载态：先显示骨架，避免加载瞬间闪一下「暂无食材」
const loading = ref(true)

/**
 * 单条冰箱食材的到期状态文案与标签颜色
 * 规则：已过期 / 今天到期 → danger；≤3 天 → warning（临期）；其余正常
 * @param {object} row 冰箱行（含 daysLeft）
 * @returns {{ text: string, type: string }} 标签文案与 Element Plus 标签类型
 */
function statusOf(row) {
  // 空值保护：极端情况下传入了空行，返回空标签避免模板报错
  if (!row || row.daysLeft === undefined) return { text: '', type: 'info' }
  // 已过期：显示逾期天数，红色提醒
  if (row.daysLeft < 0) return { text: `已过期 ${-row.daysLeft} 天`, type: 'danger' }
  // 今天到期：红色提醒
  if (row.daysLeft === 0) return { text: '今天到期', type: 'danger' }
  // 3 天内到期：橙色「临期」
  if (row.daysLeft <= EXPIRY_SOON_DAYS)
    return { text: `临期 · 剩 ${row.daysLeft} 天`, type: 'warning' }
  // 其余正常：绿色剩余天数
  return { text: `剩 ${row.daysLeft} 天`, type: 'success' }
}

/**
 * 按分类视图的 7 个折叠面板数据
 * 顺序固定为（水果→蔬菜→肉禽→蛋奶→水产→主食→其他）；调味不纳入冰箱，不展示
 * 空分类也保留面板（显示「暂无」），保证分类视图结构稳定
 */
const categoryCards = computed(() =>
  FOOD_CATEGORY_DISPLAY_ORDER.map((categoryId) => {
    // 该品类下的冰箱食材：接口已按到期日升序返回，这里过滤后顺序自然保持
    const categoryItems = items.value.filter((item) => item.categoryId === categoryId)
    return {
      key: `category-${categoryId}`,
      // 标题优先用分类接口名称；接口失败时用本地兜底名称，避免面板标题空白
      title:
        categoryNameMap.value[categoryId] || FOOD_CATEGORY_FALLBACK_NAMES[categoryId] || '其他',
      subtitle: '',
      // 分类视图不需要额外视觉强调
      variant: 'default',
      items: categoryItems,
      emptyText: '暂无',
    }
  }),
)

/**
 * 按临期视图的两个折叠面板数据
 * - 优先食用：已过期 / 今天到期 / 剩余 ≤3 天（含过期，过期的会排在最前面）
 * - 稍后食用：剩余 >3 天
 */
const expiryCards = computed(() => {
  // 先按「≤3 天」分组：items 已按到期日升序，过滤后过期项自然排最前
  const soonItems = items.value.filter((item) => item.daysLeft <= EXPIRY_SOON_DAYS)
  // 剩余天数更大的稍后食用
  const laterItems = items.value.filter((item) => item.daysLeft > EXPIRY_SOON_DAYS)
  return [
    {
      key: 'expiry-soon',
      title: '优先食用',
      subtitle: `剩余 ${EXPIRY_SOON_DAYS} 天以内（含已过期）`,
      variant: 'warning',
      items: soonItems,
      emptyText: '暂无需要优先食用的食材',
    },
    {
      key: 'expiry-later',
      title: '稍后食用',
      subtitle: `剩余超过 ${EXPIRY_SOON_DAYS} 天`,
      variant: 'normal',
      items: laterItems,
      emptyText: '暂无其他食材',
    },
  ]
})

// 当前视图要渲染的折叠面板：两种视图共用同一套面板模板，只是分组口径不同
const cards = computed(() =>
  viewMode.value === 'category' ? categoryCards.value : expiryCards.value,
)

// 折叠面板展开项：默认全部展开（按分类 7 个品类面板）
const expandedKeys = ref(FOOD_CATEGORY_DISPLAY_ORDER.map((categoryId) => `category-${categoryId}`))

// 视图切换后面板 key 全变了：重置为当前视图的全部 key，保持「默认展开」
watch(viewMode, () => {
  expandedKeys.value = cards.value.map((card) => card.key)
})

// 手动添加 / 编辑弹窗状态：mode 区分新增与编辑；form 承载全部字段
const dialog = reactive({
  visible: false,
  mode: 'create',
  submitting: false,
  form: {
    name: '',
    amount: 1,
    unit: 'g',
    boughtAt: '',
    expireAt: '',
  },
})

// 弹窗标题：新增/编辑两种文案
const dialogTitle = computed(() => (dialog.mode === 'create' ? '手动添加食材' : '编辑食材'))

// 表单校验：名称与购买日必填；数量用输入框的 min=1 + 保存前二次校验兜底
const formRules = {
  name: [{ required: true, message: '请输入食材名称', trigger: 'blur' }],
  amount: [{ required: true, message: '请输入数量', trigger: 'change' }],
  boughtAt: [{ required: true, message: '请选择购买日期', trigger: 'change' }],
}

// 表单实例：保存前调用 validate()
const formRef = ref(null)
// 编辑中的冰箱行 id：新增时为 null，保存时据此决定调 create 还是 update
let editingId = null

// 购买日期变化：新增模式下自动把到期日顺延 7 天；
// 编辑模式不覆盖（用户可能已经手动改过到期日）
watch(
  () => dialog.form.boughtAt,
  (boughtAt) => {
    // 只处理「新增 + 已选日期」的场景
    if (dialog.mode !== 'create' || !boughtAt) return
    // 到期日 = 购买日 + 默认保质期，用户之后仍可改
    dialog.form.expireAt = addDays(boughtAt, DEFAULT_SHELF_LIFE_DAYS)
  },
)

/**
 * 拉取冰箱数据与分类字典
 * 副作用：更新 items / categoryNameMap / loading；请求失败由 request 拦截器统一提示
 */
async function loadData() {
  loading.value = true
  try {
    // 并行请求：冰箱列表用于分组，分类字典用于面板标题
    const [pantryList, categoryList] = await Promise.all([
      getPantry(),
      getCategories({ type: 'ingredient' }),
    ])
    // 冰箱数组按接口返回顺序使用（已按到期日升序）
    items.value = pantryList
    // 分类 id → 名称映射，面板标题从这里取
    categoryNameMap.value = Object.fromEntries(categoryList.map((item) => [item.id, item.name]))
  } catch {
    // 失败时保持空列表，页面会落到空态，不会卡在加载骨架
    items.value = []
  } finally {
    loading.value = false
  }
}

/** 打开「手动添加」弹窗：重置表单，购买日=今天、到期日=今天+7 天 */
function openCreate() {
  editingId = null
  dialog.mode = 'create'
  // 统一以 YYYY-MM-DD 字符串在页面/接口间传递，避免时区偏移
  const today = formatDate(new Date())
  dialog.form = {
    name: '',
    amount: 1,
    unit: 'g',
    boughtAt: today,
    expireAt: addDays(today, DEFAULT_SHELF_LIFE_DAYS),
  }
  dialog.visible = true
}

/**
 * 打开编辑弹窗：回填当前冰箱行（名称也允许改，保存后按新名称重新归类）
 * @param {object} row 当前冰箱行
 */
function openEdit(row) {
  editingId = row.id
  dialog.mode = 'edit'
  dialog.form = {
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    boughtAt: row.boughtAt,
    expireAt: row.expireAt,
  }
  dialog.visible = true
}

/**
 * 保存冰箱食材（新增或编辑）
 * 副作用：调接口成功后关闭弹窗、刷新列表并提示自动归类结果
 */
async function handleSubmit() {
  // 表单基础校验（Element Plus 会滚动到第一个错误项）
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  // 名称二次校验：防止用户输入纯空格绕过 required
  const name = dialog.form.name.trim()
  if (!name) {
    ElMessage.warning('请输入食材名称')
    return
  }
  // 数量二次校验：输入框 min=1，但手动输入仍可能被清空
  if (!(Number(dialog.form.amount) > 0)) {
    ElMessage.warning('数量必须大于 0')
    return
  }

  dialog.submitting = true
  try {
    // 到期日为空时不传，交给后端按「购买日 + 字典保质期（默认 7 天）」兜底
    const payload = {
      name,
      amount: dialog.form.amount,
      unit: dialog.form.unit,
      boughtAt: dialog.form.boughtAt,
      expireAt: dialog.form.expireAt || undefined,
    }
    // 新增与编辑走不同接口，返回的都是最新冰箱行（含自动归类后的 categoryName）
    const saved =
      dialog.mode === 'create'
        ? await createPantryItem(payload)
        : await updatePantryItem(editingId, payload)
    // 提示里带上自动归类结果，让「保存后自动落面板」一眼可见
    ElMessage.success(
      dialog.mode === 'create' ? `已添加，自动归入「${saved.categoryName}」` : '已更新',
    )
    dialog.visible = false
    // 刷新全量列表：新增/改名后分类面板要跟着变
    await loadData()
  } catch {
    // 失败提示由请求层统一弹出，这里只负责解除 loading
  } finally {
    dialog.submitting = false
  }
}

/**
 * 删除冰箱食材：二次确认 → 调接口 → 刷新列表
 * @param {object} row 当前冰箱行
 */
async function handleDelete(row) {
  const confirmed = await ElMessageBox.confirm(`确定删除「${row.name}」这条记录吗？`, '删除确认', {
    type: 'warning',
    confirmButtonText: '删除',
    cancelButtonText: '取消',
  })
    .then(() => true)
    .catch(() => false)
  // 用户点了取消：直接返回
  if (!confirmed) return

  try {
    await deletePantryItem(row.id)
    ElMessage.success('已删除')
    // 删除后重新拉取，分类面板计数与临期分组同步更新
    await loadData()
  } catch {
    // 失败提示由请求层统一弹出
  }
}

// 页面挂载：拉取冰箱数据 + 分类字典
onMounted(loadData)
</script>

<template>
  <!-- R6 整改：页面更名「冰箱」 -->
  <section class="pantry-page">
    <!-- 页头由本页拥有：标题与原 extra 操作保持对应 -->
    <header class="page-heading">
      <h1 class="page-title">冰箱</h1>
      <!-- 右上角：视图切换 + 手动添加入口 -->
      <div class="page-actions">
        <!-- 视图切换：按分类（7 个品类折叠面板）/ 按临期（优先食用 + 稍后食用） -->
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="category">按分类</el-radio-button>
          <el-radio-button value="expiry">按临期</el-radio-button>
        </el-radio-group>
        <el-button type="primary" @click="openCreate">手动添加</el-button>
      </div>
    </header>

    <!-- 加载中：骨架屏占位，避免先闪一下空态 -->
    <div v-if="loading" class="pantry__loading">
      <el-skeleton animated :rows="4" />
    </div>

    <!-- 冰箱为空：引导手动添加 -->
    <EmptyState
      v-else-if="!items.length"
      description="冰箱还是空的，先把家里现有的食材记下来吧"
      action-text="手动添加"
      @action="openCreate"
    />

    <!-- 折叠面板：分类视图 7 个面板、临期视图 2 个面板；默认全部展开 -->
    <el-collapse
      v-else
      v-model="expandedKeys"
      class="pantry__collapse"
      :class="`pantry__collapse--${viewMode}`"
    >
      <el-collapse-item v-for="panel in cards" :key="panel.key" :name="panel.key">
        <!-- 面板头：分类名 / 分组名 + 临期说明 + 条目数 -->
        <template #title>
          <div class="pantry-panel__head">
            <div class="pantry-panel__title-group">
              <span
                class="pantry-panel__title"
                :class="{ 'pantry-panel__title--warning': panel.variant === 'warning' }"
              >
                {{ panel.title }}
              </span>
              <!-- 临期视图才有副标题（说明分组口径） -->
              <span v-if="panel.subtitle" class="pantry-panel__subtitle">
                {{ panel.subtitle }}
              </span>
            </div>
            <span class="pantry-panel__count">{{ panel.items.length }} 项</span>
          </div>
        </template>

        <!-- 空分类 / 空分组：保留面板但提示暂无，保证视图结构稳定 -->
        <p v-if="!panel.items.length" class="pantry-panel__empty">{{ panel.emptyText }}</p>

        <!-- 冰箱食材条目：第一行名称/数量，第二行到期状态 + 圆形图标操作按钮 -->
        <ul v-else class="pantry-panel__list">
          <li v-for="row in panel.items" :key="row.id" class="pantry-item">
            <!-- 第一行：食材名（左）+ 数量展示（右） -->
            <div class="pantry-item__main">
              <span class="pantry-item__name">{{ row.name }}</span>
              <span class="pantry-item__amount">{{ row.display }}</span>
            </div>
            <!-- 第二行：左侧到期状态与日期，右侧编辑/删除圆形图标按钮（沿用采购清单的按钮样式） -->
            <div class="pantry-item__meta">
              <div class="pantry-item__status">
                <el-tag :type="statusOf(row).type" size="small" effect="plain">
                  {{ statusOf(row).text }}
                </el-tag>
                <span class="pantry-item__date">到期 {{ row.expireAt }}</span>
              </div>
              <div class="pantry-item__actions">
                <el-button
                  type="primary"
                  plain
                  circle
                  title="编辑"
                  aria-label="编辑"
                  :icon="EditPen"
                  @click="openEdit(row)"
                />
                <el-button
                  type="danger"
                  plain
                  circle
                  title="删除"
                  aria-label="删除"
                  :icon="Delete"
                  @click="handleDelete(row)"
                />
              </div>
            </div>
          </li>
        </ul>
      </el-collapse-item>
    </el-collapse>

    <!-- 手动添加 / 编辑弹窗 -->
    <el-dialog v-model="dialog.visible" :title="dialogTitle" width="min(520px, 92vw)">
      <el-form ref="formRef" :model="dialog.form" :rules="formRules" label-width="88px">
        <!-- 食材名称：自由输入，保存时由后端自动归类 -->
        <el-form-item label="食材名称" prop="name">
          <el-input
            v-model="dialog.form.name"
            maxlength="20"
            show-word-limit
            placeholder="例如：番茄、鸡蛋、苹果"
          />
          <p class="pantry-dialog__help">
            保存后按名称自动归入 7 个品类（调味类不纳入冰箱），识别不了归入「其他」
          </p>
        </el-form-item>

        <!-- 数量 + 单位：单位下拉只有 g / ml / 个 -->
        <el-form-item label="数量" prop="amount">
          <div class="pantry-dialog__qty">
            <el-input-number
              v-model="dialog.form.amount"
              :min="1"
              :precision="0"
              :step="1"
              class="pantry-dialog__number"
            />
            <el-select v-model="dialog.form.unit" class="pantry-dialog__unit">
              <el-option v-for="unit in UNIT_OPTIONS" :key="unit" :label="unit" :value="unit" />
            </el-select>
          </div>
        </el-form-item>

        <!-- 购买日期：默认今天，改动后新增模式会自动顺延到期日 -->
        <el-form-item label="购买日期" prop="boughtAt">
          <el-date-picker
            v-model="dialog.form.boughtAt"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择购买日期"
            class="pantry-dialog__date"
          />
        </el-form-item>

        <!-- 到期日期：默认购买日 + 7 天，可手动调整 -->
        <el-form-item label="到期日期">
          <el-date-picker
            v-model="dialog.form.expireAt"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="默认购买日期 + 7 天"
            class="pantry-dialog__date"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="dialog.submitting" @click="handleSubmit">
          保存
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped lang="scss">
// 加载骨架：面板区域内留白，避免贴边
.pantry__loading {
  padding: $spacing-sm 0;
}

// 折叠面板容器：网格排布让面板并排（桌面 3 列 / 平板 2 列 / 手机 1 列），不再每个面板独占一行
.pantry__collapse {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: $spacing-md;
  // 面板高度不拉平：内容少的面板不被强行撑高，减少空白
  align-items: start;
  // 去掉 Element Plus 默认的上下边框，用面板自身的描边区分
  border-top: none;
  border-bottom: none;
}

// 按临期视图固定 2 列：只有两个面板，避免第 3 列留空（分类视图自动 3 列）
.pantry__collapse--expiry {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

// 手机：面板单列铺满，间距收窄
@media (max-width: $bp-mobile) {
  .pantry__collapse {
    grid-template-columns: 1fr;
    gap: $spacing-sm;
  }
}

// 单个折叠面板：描边圆角，内容不溢出
.pantry__collapse :deep(.el-collapse-item) {
  overflow: hidden;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// 去掉面板默认分隔线：改用每个面板自己的描边区分
.pantry__collapse :deep(.el-collapse-item__header),
.pantry__collapse :deep(.el-collapse-item__wrap) {
  border-bottom: none;
}

// 分组标题和食材共用白底，以边线与字重区分层次
.pantry__collapse :deep(.el-collapse-item__header) {
  height: auto;
  min-height: 52px;
  padding: 0 $spacing-md;
  background-color: $bg-white;
  border-bottom: 1px solid $border-color-light;
}

// 面板内容：去掉 Element Plus 默认底部留白，间距交给每个条目
.pantry__collapse :deep(.el-collapse-item__content) {
  padding-bottom: 0;
}

// 面板头：左侧标题 + 右侧条目数；header 本身是 flex，标题区撑满剩余宽度
.pantry-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $spacing-sm;
  width: 100%;
  min-width: 0;
}

// 标题组：标题与副标题同一行（空间不够时自动换行）
.pantry-panel__title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px $spacing-sm;
  min-width: 0;
}

// 面板标题：分类名 / 分组名
.pantry-panel__title {
  font-size: $font-size-md;
  font-weight: 600;
  color: $text-primary;
}

// 优先食用面板：标题用提醒橙，和普通分类面板区分
.pantry-panel__title--warning {
  color: $color-accent;
}

// 分组副标题：临期视图说明分组口径
.pantry-panel__subtitle {
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 条目数：弱化小字
.pantry-panel__count {
  flex-shrink: 0;
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 空分类提示：左右留出与条目一致的内边距
.pantry-panel__empty {
  padding: $spacing-md;
  font-size: $font-size-sm;
  color: $text-placeholder;
  text-align: center;
}

// 条目列表
.pantry-panel__list {
  display: flex;
  flex-direction: column;
}

// 单条冰箱食材：两行结构（名称/数量 + 状态/操作），左右内边距避免文字贴边框
.pantry-item {
  display: flex;
  flex-direction: column;
  gap: $spacing-xs;
  padding: $spacing-sm $spacing-md;
  border-bottom: 1px solid $border-color-light;

  // 最后一条：去掉分隔线，保留底部内边距
  &:last-child {
    padding-bottom: $spacing-md;
    border-bottom: none;
  }
}

// 第一行：名称与数量两端对齐
.pantry-item__main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: $spacing-sm;
}

// 食材名：过长时省略，避免撑破面板
.pantry-item__name {
  min-width: 0;
  overflow: hidden;
  font-size: $font-size-base;
  color: $text-primary;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// 数量：弱化颜色，与名称区分
.pantry-item__amount {
  flex-shrink: 0;
  font-size: $font-size-sm;
  color: $text-regular;
}

// 第二行：左侧到期状态/日期，右侧图标操作按钮
.pantry-item__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: $spacing-xs $spacing-sm;
}

// 到期状态与日期：同一行排列
.pantry-item__status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: $spacing-xs;
}

// 到期日期：小字辅助信息
.pantry-item__date {
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 操作按钮组：编辑/删除圆形图标按钮，右对齐
.pantry-item__actions {
  display: flex;
  align-items: center;
  gap: $spacing-xs;
}

// 弹窗说明文字：独占一行的小字
.pantry-dialog__help {
  width: 100%;
  margin-top: $spacing-xs;
  font-size: $font-size-xs;
  line-height: 1.4;
  color: $text-secondary;
}

// 数量与单位同一行
.pantry-dialog__qty {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  width: 100%;
}

// 数量输入框：固定宽度
.pantry-dialog__number {
  width: 150px;
}

// 单位下拉：固定宽度
.pantry-dialog__unit {
  width: 90px;
}

// 日期控件：占满整行
.pantry-dialog__date {
  width: 100%;
}
</style>
