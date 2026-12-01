<!-- 本周采购：按计划生成，可补充、改量、删除、预览与导出。 -->
<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Delete } from '@element-plus/icons-vue'

import { getIngredients } from '@/api/dict'
import { getPlan } from '@/api/plan'
import EmptyState from '@/components/EmptyState.vue'
import { useShoppingStore, useUserStore } from '@/stores'
import { UNITS } from '@/utils/constants'
import { formatWeekRange, getBeijingDate, getWeekStart } from '@/utils/date'
import { exportElementToPdf } from '@/utils/exportPdf'

const router = useRouter()
const shoppingStore = useShoppingStore()
const userStore = useUserStore()

// 本周起始日：与周计划共用北京时间
const weekStart = getWeekStart(getBeijingDate())
// 周范围文案
const rangeText = formatWeekRange(weekStart)
// 计划信息：条目数 / 计划指纹 / 加载态（R5 自动生成采购清单用）
const planItemCount = ref(0)
const planSignature = ref('')
const planLoading = ref(false)
// 自动生成中：控制骨架屏与避免重复请求
const autoGenerating = ref(false)

// 当前家庭的采购清单由 Store 保持
const purchaseList = computed(() => shoppingStore.purchaseList)
const manualDialog = reactive({
  visible: false,
  submitting: false,
  form: { ingredientId: '', amount: 500, unit: 'g', note: '' },
})
const ingredientOptions = ref([])
const unitOptions = UNITS.map((unit) => ({ label: unit, value: unit }))
// 选中食材后自动带出它的基准单位（如牛奶=ml、番茄=g），减少手动选单位的出错
watch(
  () => manualDialog.form.ingredientId,
  (ingredientId) => {
    const ingredient = ingredientOptions.value.find((item) => item.value === ingredientId)
    if (ingredient) manualDialog.form.unit = ingredient.unitBase
  },
)

// 导出 PDF 状态与离屏打印区域
const exporting = ref(false)
const printRef = ref(null)

// 预览清单弹窗：预览只读，不会锁定清单
const previewVisible = ref(false)

/** 打开预览清单弹窗 */
function openPreviewDialog() {
  previewVisible.value = true
}

/** 生成计划指纹：与后端 buildPlanSignature 保持完全一致（用于判断清单是否需自动刷新） */
function buildPlanSignature(items) {
  return items
    .map((item) => `${item.date}|${item.mealType}|${item.recipeId}|${item.servings}`)
    .sort()
    .join(';')
}

/**
 * 只拉取本周计划信息（R5 删除前端预聚合：清单统一由后端聚合接口生成）
 * 副作用：更新计划条目数、指纹与加载状态
 */
async function loadPlanInfo() {
  planLoading.value = true
  try {
    const plan = await getPlan({ weekStart })
    planItemCount.value = plan.items.length
    planSignature.value = buildPlanSignature(plan.items)
    return true
  } catch {
    planItemCount.value = 0
    planSignature.value = ''
    return false
  } finally {
    planLoading.value = false
  }
}

/**
 * 自动生成/刷新采购清单（R5）：
 * - 没有清单且本周有排餐 → 自动生成；
 * - 计划指纹变化时沿用自动刷新。
 */
async function autoGenerateIfNeeded() {
  if (autoGenerating.value || planItemCount.value === 0) return
  const list = shoppingStore.purchaseList
  if (list) {
    if (list.planSignature === planSignature.value) return
  }
  autoGenerating.value = true
  try {
    await shoppingStore.generate(weekStart)
  } catch {
    // 失败提示由请求层统一弹出，页面保留空态/骨架
  } finally {
    autoGenerating.value = false
  }
}

/**
 * 同时读取计划与采购清单，两者成功才允许自动生成。
 * 副作用：更新页面数据，并可能请求服务端生成采购清单。
 */
async function loadAll() {
  // 请求期间若退出或换家庭，旧计划的返回结果不能触发新家庭的生成流程
  const token = userStore.token
  const familyId = userStore.userInfo?.familyId
  const [hasPlanResponse, hasListResponse] = await Promise.all([
    loadPlanInfo(),
    shoppingStore.fetchPurchaseList(weekStart),
  ])
  if (
    hasPlanResponse &&
    hasListResponse &&
    token === userStore.token &&
    familyId === userStore.userInfo?.familyId
  ) {
    await autoGenerateIfNeeded()
  }
}

// 首次进入：加载数据 + 手动添加的食材选项（采购清单由计划自动生成，无需手动点按钮）
onMounted(async () => {
  await loadAll()
  try {
    const ingredientList = await getIngredients()
    ingredientOptions.value = ingredientList.map((item) => ({
      label: item.name,
      value: item.id,
      unitBase: item.unitBase,
    }))
  } catch {
    ingredientOptions.value = []
  }
})

/** 去一周计划页排菜 */
function goPlan() {
  router.push('/plan')
}

/**
 * 修改采购项分量（成功后更新显示分量，失败时回滚）
 * @param {object} item 采购项
 * @param {number} value 新分量
 * @param {number} oldValue 修改前的分量
 */
async function handlePurchaseAmountChange(item, value, oldValue) {
  const amount = Math.round(Number(value) || 0)
  if (amount <= 0) {
    item.amount = oldValue
    ElMessage.warning('分量必须大于 0')
    return
  }
  try {
    await shoppingStore.updatePurchaseAmount(item, amount)
  } catch {
    item.amount = oldValue
  }
}

/** 删除采购项（二次确认） */
async function handleRemovePurchaseItem(item) {
  const confirmed = await ElMessageBox.confirm(
    `确定从采购清单删除「${item.name}」吗？`,
    '删除提示',
    {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    },
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return
  try {
    await shoppingStore.removePurchaseItem(item)
    ElMessage.success('已删除')
  } catch {
    // 失败提示由请求层统一弹出
  }
}

/**
 * 打开手动添加弹窗
 */
function openManualDialog() {
  Object.assign(manualDialog.form, { ingredientId: '', amount: 500, unit: 'g', note: '' })
  manualDialog.visible = true
}

/** 手动添加确认：校验后保存采购项，成功再关闭 */
async function handleManualConfirm() {
  if (!manualDialog.form.ingredientId) {
    ElMessage.warning('请选择食材')
    return
  }
  if (!(Number(manualDialog.form.amount) > 0)) {
    ElMessage.warning('分量必须大于 0')
    return
  }
  manualDialog.submitting = true
  try {
    const payload = {
      ingredientId: manualDialog.form.ingredientId,
      amount: manualDialog.form.amount,
      unit: manualDialog.form.unit,
      note: manualDialog.form.note,
    }
    // 后端返回新的完整清单，Store 会替换当前家庭的缓存。
    await shoppingStore.addPurchaseItem(payload)
    ElMessage.success('已添加')
    manualDialog.visible = false
  } catch {
    // 失败提示由请求层统一弹出
  } finally {
    manualDialog.submitting = false
  }
}

/**
 * 生成采购清单纯文本（复制用）：采购清单包含食材名、分量和来源
 * @returns {string}
 */
function buildListText() {
  if (!purchaseList.value) return ''
  const lines = ['家庭菜篮子 · 采购清单', `周期：${rangeText}`, '']
  purchaseList.value.groups.forEach((group) => {
    lines.push(`【${group.categoryName}】`)
    group.items.forEach((item) => {
      // 分类食材同样把来源菜谱写入复制文本
      const sourceText = item.sources?.length ? `（来源：${item.sources.join('、')}）` : ''
      lines.push(`  ${item.name}  ${item.display}${sourceText}`)
    })
  })
  const unmergeable = purchaseList.value.unmergeableGroup
  if (unmergeable.items.length) {
    lines.push(`【${unmergeable.categoryName}】`)
    unmergeable.items.forEach((item) => {
      // R5：按需购买组把来源菜谱一起写进复制文本，便于对照是哪道菜缺用量
      const sourceText = item.sources?.length ? `（来源：${item.sources.join('、')}）` : ''
      const displayText = item.isUnknownAmount ? '按需购买' : `${item.display}  按需购买`
      lines.push(`  ${item.name}  ${displayText}${sourceText}`)
    })
  }
  lines.push('', `共 ${shoppingStore.purchaseItemCount} 项`)
  return lines.join('\n')
}

/** 兜底复制：老浏览器没有 Clipboard API 时用隐藏 textarea + execCommand */
function fallbackCopy(text) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand('copy')
  document.body.removeChild(textarea)
  return copied
}

/** 复制采购清单文本到剪贴板 */
async function handleCopy() {
  const text = buildListText()
  if (!text) {
    ElMessage.warning('当前没有可复制的采购清单')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('采购清单已复制到剪贴板')
  } catch {
    // 剪贴板权限被拒时走兜底方案
    if (fallbackCopy(text)) ElMessage.success('采购清单已复制到剪贴板')
    else ElMessage.error('复制失败，请手动选择文本复制')
  }
}

/** 导出采购清单为 PDF（离屏打印区域 → html2canvas → jsPDF） */
async function handleExportPdf() {
  if (!printRef.value) return
  exporting.value = true
  try {
    await nextTick()
    await exportElementToPdf(printRef.value, `采购清单-${weekStart}.pdf`)
    ElMessage.success('PDF 已导出')
  } catch (error) {
    console.warn('[采购清单] PDF 导出失败：', error)
    ElMessage.error('PDF 导出失败，请重试')
  } finally {
    exporting.value = false
  }
}

/** 离屏打印区域的行数据：采购清单按品类分组（只含食材名与分量） */
const printRows = computed(() => {
  const rows = []
  if (!purchaseList.value) return rows
  purchaseList.value.groups.forEach((group) => {
    rows.push({ type: 'group', key: `g-${group.categoryId}`, text: group.categoryName })
    group.items.forEach((item) => {
      rows.push({ type: 'item', key: `i-${item.id}`, name: item.name, display: item.display })
    })
  })
  const unmergeable = purchaseList.value.unmergeableGroup
  if (unmergeable.items.length) {
    rows.push({ type: 'group', key: 'g-unmergeable', text: unmergeable.categoryName })
    unmergeable.items.forEach((item) => {
      rows.push({ type: 'item', key: `u-${item.id}`, name: item.name, display: item.display })
    })
  }
  return rows
})
</script>

<template>
  <!-- 页面容器：仅本周（R5 删除周切换） -->
  <section class="shopping-page">
    <!-- 页头由本页拥有：标题与原 extra 操作保持对应 -->
    <header class="page-heading">
      <h1 class="page-title">采购清单</h1>
      <div class="page-actions">
        <div class="shopping__extra">
          <span class="shopping__range">{{ rangeText }}</span>
        </div>
      </div>
    </header>

    <!-- 加载中：计划信息 + 自动生成清单 -->
    <div v-if="planLoading || autoGenerating || shoppingStore.loading" class="shopping__loading">
      <el-skeleton animated :rows="6" />
    </div>

    <!-- 本周没排餐且未生成清单：引导去排计划 -->
    <EmptyState
      v-else-if="!purchaseList && planItemCount === 0"
      description="本周还没有排餐，先去一周计划排好菜，采购清单会自动生成"
      action-text="去排计划"
      @action="goPlan"
    />

    <!-- 有排餐但清单生成失败：给一个重试入口（正常会自动生成，不会看到这个空态） -->
    <EmptyState
      v-else-if="!purchaseList"
      description="采购清单生成失败，请稍后重试"
      action-text="重新加载"
      @action="loadAll"
    />

    <!-- 清单主体 -->
    <template v-else>
      <EmptyState
        v-if="!shoppingStore.purchaseItemCount"
        description="清单暂无采购项，可以手动添加食材"
      />
      <!-- 按品类分组的清单 -->
      <div class="shopping__groups">
        <section
          v-for="group in purchaseList.groups"
          :key="group.categoryId"
          class="shopping__group"
        >
          <header class="shopping__group-head">
            <h3 class="shopping__group-title">{{ group.categoryName }}</h3>
            <span class="shopping__group-count">{{ group.items.length }} 项</span>
          </header>
          <div v-for="item in group.items" :key="item.id" class="shopping__row">
            <!-- 左侧：食材名 + 来源菜谱（分类食材同样备注来源） -->
            <div class="shopping__name-group">
              <span class="shopping__name">{{ item.name }}</span>
              <em v-if="item.sources && item.sources.length" class="shopping__source">
                来源：{{ item.sources.join('\n') }}
              </em>
            </div>
            <!-- 右侧：第一行数量表单/单位，第二行建议与状态标签（换行显示） -->
            <div class="shopping__qty-group">
              <div class="shopping__qty-line">
                <!-- 调味类按需购买：不识别用量，显示文字提示 -->
                <span v-if="item.isUnknownAmount" class="shopping__need">按需购买</span>
                <el-input-number
                  v-else
                  :model-value="item.amount"
                  :min="1"
                  :max="100000"
                  size="small"
                  class="shopping__amount-input"
                  @change="(value, oldValue) => handlePurchaseAmountChange(item, value, oldValue)"
                />
                <span class="shopping__unit">
                  {{ item.isUnknownAmount ? '' : item.unit }}
                </span>
              </div>
              <div v-if="item.source === 'manual'" class="shopping__meta-line">
                <el-tag type="info" size="small" effect="plain">手动</el-tag>
              </div>
            </div>
            <div class="shopping__row-actions">
              <el-button
                type="danger"
                plain
                circle
                title="删除"
                aria-label="删除"
                :icon="Delete"
                @click="handleRemovePurchaseItem(item)"
              />
            </div>
          </div>
        </section>

        <!-- 不可换算/无用量分组：左侧名称+来源，右侧按需购买/分量表单换行 + 删除按钮 -->
        <section v-if="purchaseList.unmergeableGroup.items.length > 0" class="shopping__group">
          <header class="shopping__group-head">
            <h3 class="shopping__group-title">
              {{ purchaseList.unmergeableGroup.categoryName }}
            </h3>
            <span class="shopping__group-hint"> 菜谱未提供用量，购买时自行决定 </span>
            <span class="shopping__group-count">
              {{ purchaseList.unmergeableGroup.items.length }} 项
            </span>
          </header>
          <div
            v-for="item in purchaseList.unmergeableGroup.items"
            :key="item.id"
            class="shopping__row"
          >
            <!-- 左侧：食材名称 + 来源菜谱（多处来源按行展示） -->
            <span class="shopping__name">
              {{ item.name }}
              <em v-if="item.sources && item.sources.length" class="shopping__source">
                来源：{{ item.sources.join('\n') }}
              </em>
            </span>
            <!-- 右侧：有数量的显示表单，无用量统一显示「按需购买」 -->
            <div class="shopping__qty-group">
              <div class="shopping__qty-line">
                <span v-if="item.isUnknownAmount" class="shopping__need">按需购买</span>
                <el-input-number
                  v-else
                  :model-value="item.amount"
                  :min="1"
                  :max="100000"
                  size="small"
                  class="shopping__amount-input"
                  @change="(value, oldValue) => handlePurchaseAmountChange(item, value, oldValue)"
                />
                <span class="shopping__unit">
                  {{ item.isUnknownAmount ? '' : item.unit }}
                </span>
              </div>
            </div>
            <div class="shopping__row-actions">
              <el-button
                type="danger"
                plain
                circle
                title="删除"
                aria-label="删除"
                :icon="Delete"
                @click="handleRemovePurchaseItem(item)"
              />
            </div>
          </div>
        </section>
      </div>
    </template>
    <!-- 底部操作栏：没有排餐时也可手动补充食材。 -->
    <div
      v-if="!planLoading && !autoGenerating && !shoppingStore.loading"
      class="shopping__footer-fixed"
    >
      <div class="shopping__footer">
        <span class="shopping__footer-item">共 {{ shoppingStore.purchaseItemCount }} 项</span>
        <div class="shopping__footer-actions">
          <el-button @click="openManualDialog">手动添加</el-button>
          <el-button
            type="primary"
            :disabled="!shoppingStore.purchaseItemCount"
            @click="openPreviewDialog"
            >预览清单</el-button
          >
        </div>
      </div>
    </div>

    <!-- 离屏打印区域：导出采购清单 PDF（只含食材名与分量） -->
    <div ref="printRef" class="shopping__print">
      <h2 class="shopping__print-title">家庭菜篮子 · 采购清单</h2>
      <p class="shopping__print-meta">周期：{{ rangeText }}</p>
      <table class="shopping__print-table">
        <thead>
          <tr>
            <th>食材</th>
            <th>分量</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in printRows" :key="row.key">
            <tr v-if="row.type === 'group'">
              <td colspan="2" class="shopping__print-group">{{ row.text }}</td>
            </tr>
            <tr v-else>
              <td>{{ row.name }}</td>
              <td>{{ row.display }}</td>
            </tr>
          </template>
        </tbody>
      </table>
      <p class="shopping__print-total">共 {{ shoppingStore.purchaseItemCount }} 项</p>
    </div>

    <!-- 预览清单弹窗：不锁定清单，复制和导出在预览中提供 -->
    <el-dialog
      v-model="previewVisible"
      title="预览采购清单"
      width="640px"
      :close-on-click-modal="false"
      class="shopping__preview-dialog"
    >
      <div v-if="purchaseList" class="shopping__preview-dialog-body">
        <p class="shopping__preview-dialog-meta">
          周期：{{ rangeText }} · 共 {{ shoppingStore.purchaseItemCount }} 项
        </p>
        <!-- 按品类分组展示（只读） -->
        <div
          v-for="group in purchaseList.groups"
          :key="group.categoryId"
          class="shopping__preview-dialog-group"
        >
          <h4 class="shopping__preview-dialog-title">{{ group.categoryName }}</h4>
          <div v-for="item in group.items" :key="item.id" class="shopping__preview-dialog-row">
            <span class="shopping__preview-dialog-name">{{ item.name }}</span>
            <span class="shopping__preview-dialog-amount">{{ item.display }}</span>
            <!-- 预览只展示食材与分量与手动标记 -->
            <el-tag v-if="item.source === 'manual'" type="info" size="small" effect="plain">
              手动
            </el-tag>
          </div>
        </div>
        <!-- 不可换算分组同样在预览里展示 -->
        <div
          v-if="purchaseList.unmergeableGroup.items.length > 0"
          class="shopping__preview-dialog-group"
        >
          <h4 class="shopping__preview-dialog-title">
            {{ purchaseList.unmergeableGroup.categoryName }}
          </h4>
          <div
            v-for="item in purchaseList.unmergeableGroup.items"
            :key="item.id"
            class="shopping__preview-dialog-row"
          >
            <span class="shopping__preview-dialog-name">{{ item.name }}</span>
            <span class="shopping__preview-dialog-amount">{{ item.display }}</span>
          </div>
        </div>
      </div>
      <!-- 预览、复制和导出都不会改变清单。 -->
      <template #footer>
        <el-button @click="handleCopy">复制清单</el-button>
        <el-button type="primary" :loading="exporting" @click="handleExportPdf">导出 PDF</el-button>
      </template>
    </el-dialog>

    <!-- 手动添加弹窗：沿用原采购表单补充食材 -->
    <el-dialog v-model="manualDialog.visible" width="420px">
      <el-form label-width="72px">
        <el-form-item label="食材">
          <el-select
            v-model="manualDialog.form.ingredientId"
            placeholder="请选择食材"
            filterable
            class="shopping__dialog-field"
          >
            <el-option
              v-for="item in ingredientOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="分量">
          <el-input-number v-model="manualDialog.form.amount" :min="1" :max="100000" />
        </el-form-item>
        <el-form-item label="单位">
          <el-select v-model="manualDialog.form.unit" class="shopping__dialog-unit">
            <el-option
              v-for="item in unitOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="manualDialog.form.note" placeholder="可填写品牌 / 规格等" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="manualDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="manualDialog.submitting" @click="handleManualConfirm">
          添加
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped lang="scss">
// 页头：本周日期范围。
.shopping__extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: $spacing-sm;
}

// 周范围文字
.shopping__range {
  font-size: $font-size-base;
  color: $text-regular;
}

// 页面给固定操作栏留空间。
.shopping-page {
  padding-bottom: 96px;
}

// 加载容器：给骨架屏留内边距
.shopping__loading {
  padding: $spacing-lg;
}

// 分组容器
.shopping__groups {
  display: flex;
  flex-direction: column;
  gap: $spacing-md;
}

// 清单以白色分类分组承载，来源与数量直接在行内展示
.shopping__group {
  padding: $spacing-md $spacing-lg;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// 分组头部：品类名 + 条目数
.shopping__group-head {
  display: flex;
  align-items: baseline;
  gap: $spacing-sm;
  padding-bottom: $spacing-sm;
  margin-bottom: $spacing-sm;
  border-bottom: 1px solid $border-color-light;
}

// 分组标题
.shopping__group-title {
  font-size: $font-size-md;
  color: $text-primary;
}

// 分组条目数
.shopping__group-count {
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 不可换算提示文字
.shopping__group-hint {
  font-size: $font-size-xs;
  color: $color-accent;
}

// 清单项：左侧食材名；右侧数量表单；删除按钮贴右
.shopping__row {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) auto 36px;
  gap: $spacing-md;
  align-items: center;
  padding: $spacing-sm 0;
  font-size: $font-size-sm;
  border-bottom: 1px solid rgba($border-color-light, 0.6);

  &:last-child {
    border-bottom: none;
  }
}

// 右侧数量区：第一行表单/单位，第二行建议与标签
.shopping__qty-group {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  min-width: 190px;
}

// 数量表单行
.shopping__qty-line {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: $spacing-xs;
}

// 数量区第二行：手动标记 / 按需购买等附加信息（换行显示）
.shopping__meta-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: $spacing-xs;
}

// 无用量「按需购买」：右侧文字提示
.shopping__need {
  font-size: $font-size-sm;
  color: $text-secondary;
  white-space: nowrap;
}

// 删除按钮列：贴右
.shopping__row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

// 食材名 + 来源菜谱：一个单元格内纵向排列，避免来源被当成独立网格列
.shopping__name-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

// 食材名：占剩余宽度
.shopping__name {
  min-width: 0;
  color: $text-primary;
}

// 分量输入框宽度
.shopping__amount-input {
  width: 130px;
}

// 单位文字
.shopping__unit {
  min-width: 32px;
  color: $text-secondary;
}

// 备注：显示在食材名下方，小号弱化
.shopping__note {
  display: block;
  font-size: $font-size-xs;
  font-style: normal;
  color: $text-secondary;
}

// 按需购买的来源菜谱：显示在食材名下方，多处来源按行展示
.shopping__source {
  display: block;
  margin-top: 2px;
  font-size: $font-size-xs;
  font-style: normal;
  color: $text-secondary;
  white-space: pre-line;
}

// 固定操作区用边线分隔，避免和内容卡片重复叠加阴影
.shopping__footer {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-lg;
  align-items: center;
  padding: $spacing-md $spacing-lg;
  background-color: $bg-white;
  border-top: 1px solid $border-color-light;
}

// 合计项文字
.shopping__footer-item {
  font-size: $font-size-sm;
  color: $text-regular;
}

// 底部操作按钮
.shopping__footer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;
  align-items: center;
  margin-left: auto;
}

// 固定底部栏容器：固定在视口底部，左右与页面内边距对齐
.shopping__footer-fixed {
  position: fixed;
  right: max(#{$spacing-xl}, calc((100% - #{$content-max-width}) / 2));
  bottom: 0;
  left: max(#{$spacing-xl}, calc((100% - #{$content-max-width}) / 2));
  z-index: 20;
  border-radius: $radius-md $radius-md 0 0;
  overflow: hidden;
}

// 弹窗下拉宽度
.shopping__dialog-field {
  width: 100%;
}

// 弹窗单位宽度
.shopping__dialog-unit {
  width: 120px;
}

// 离屏打印区域：固定在屏幕外，供 html2canvas 截图（页面不可见）
.shopping__print {
  position: fixed;
  top: 0;
  left: -10000px;
  width: 760px;
  padding: 24px;
  color: #333;
  background-color: #fff;
}

// 打印标题
.shopping__print-title {
  margin-bottom: 8px;
  font-size: 22px;
  text-align: center;
}

// 打印周期
.shopping__print-meta {
  margin-bottom: 16px;
  font-size: 12px;
  color: #666;
  text-align: center;
}

// 打印表格
.shopping__print-table {
  width: 100%;
  font-size: 13px;
  border-collapse: collapse;

  th,
  td {
    padding: 6px 8px;
    text-align: left;
    border-bottom: 1px solid #ddd;
  }

  th {
    font-weight: 600;
    background-color: #f5f7fa;
  }
}

// 打印分组行
.shopping__print-group {
  font-weight: 600;
  background-color: #fafafa;
}

// 打印合计行
.shopping__print-total {
  margin-top: 16px;
  font-size: 15px;
  font-weight: 600;
  text-align: right;
}

// 预览弹窗内容区：限制高度并允许上下滚动，保证长清单也能完整预览
.shopping__preview-dialog-body {
  max-height: 52vh;
  padding-right: $spacing-xs;
  overflow-y: auto;
}

// 预览弹窗顶部信息
.shopping__preview-dialog-meta {
  padding-bottom: $spacing-sm;
  margin-bottom: $spacing-sm;
  font-size: $font-size-xs;
  color: $text-secondary;
  border-bottom: 1px dashed $border-color;
}

// 预览分组
.shopping__preview-dialog-group {
  margin-bottom: $spacing-md;
}

// 预览分组标题
.shopping__preview-dialog-title {
  margin-bottom: $spacing-xs;
  font-size: $font-size-sm;
  font-weight: 600;
  color: $text-primary;
}

// 预览行：食材名 + 分量 + 标签
.shopping__preview-dialog-row {
  display: flex;
  gap: $spacing-sm;
  align-items: center;
  padding: $spacing-xs 0;
  font-size: $font-size-sm;
  border-bottom: 1px solid rgba($border-color-light, 0.6);

  &:last-child {
    border-bottom: none;
  }
}

// 预览食材名
.shopping__preview-dialog-name {
  flex: 1;
  color: $text-regular;
}

// 预览分量
.shopping__preview-dialog-amount {
  min-width: 96px;
  color: $text-primary;
}

// 手机断点（R5）：分组单列、行内换行、固定底部栏避开底部 Tab
@media (max-width: $bp-mobile) {
  // 清单内容避开固定操作栏与底部导航。
  .shopping-page {
    padding-bottom: 170px;
  }

  .shopping__group {
    padding: $spacing-md;
  }

  .shopping__group-head {
    flex-wrap: wrap;
  }

  // 采购行：第一行食材名/来源，第二行右侧数量与删除按钮，建议/标签在数量下方换行
  .shopping__row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 36px;
    align-items: center;
    gap: $spacing-xs;
    padding: $spacing-sm 0;
  }

  .shopping__name {
    grid-column: 1 / -1;
    flex: 1 1 100%;
    min-width: 0;
  }

  // 数量区：第一行表单+单位，第二行建议/标签，整体靠右
  .shopping__qty-group {
    grid-column: 1;
    min-width: 0;
    width: 100%;
  }

  .shopping__qty-line {
    justify-content: flex-end;
    flex-wrap: wrap;
  }

  .shopping__meta-line {
    justify-content: flex-end;
  }

  .shopping__row-actions {
    grid-column: 2;
    flex-shrink: 0;
  }

  // 数量输入为单位和删除按钮留空间。
  .shopping__amount-input {
    width: 100px;
  }

  // 固定合计栏：抬到底部 Tab 之上，左右留 16px
  .shopping__footer-fixed {
    right: $spacing-md;
    left: $spacing-md;
    bottom: calc(#{$bottom-tab-height} + env(safe-area-inset-bottom));
  }

  .shopping__footer {
    gap: $spacing-sm;
    padding: $spacing-sm $spacing-md;
  }

  .shopping__footer-actions {
    width: 100%;
    margin-left: 0;
  }

  // 底部按钮保持足够的触摸面积。
  .shopping__footer-actions :deep(.el-button) {
    min-height: 44px;
    margin-left: 0;
  }
}
</style>
