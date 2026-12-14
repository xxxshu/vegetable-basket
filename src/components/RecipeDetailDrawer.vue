<!--
  菜谱详情抽屉（R3 重构 + 验收整改）
  - 底部弹出：手机全屏宽度，桌面限宽 960px 居中；高度随内容自适应（无大片空白）
  - 内容：封面/emoji、完整简介、美化标签、食材名称清单、做法入口
  - 「文图做法」跳转独立详情页 /recipes/:id/text；「视频做法」新窗口打开 B 站
  - 家庭操作：想吃通知；已在计划里的场景可隐藏加入按钮
-->
<script setup>
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { Close } from '@element-plus/icons-vue'

import { getRecipeDetail, notifyRecipeWant } from '@/api/recipe'
import AddPlanItemDialog from '@/components/AddPlanItemDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import { useUserStore } from '@/stores'
import { getRecipeKcal, getRecipeMethodLabel, getRecipeStars } from '@/utils/recipeDisplay'

// 只有可见且有热量的详情才加载仪表盘，不把图表带进菜谱首屏。
const RecipeCaloriesGauge = defineAsyncComponent(() => import('./RecipeCaloriesGauge.vue'))

const props = defineProps({
  // 抽屉显隐（v-model）
  modelValue: { type: Boolean, default: false },
  // 要查看的菜谱 id
  recipeId: { type: [Number, String], default: null },
  // 已安排的菜可以复用详情而不露出重复加入入口，推荐详情仍可加入。
  showAddToPlan: { type: Boolean, default: true },
})

const emit = defineEmits(['update:modelValue', 'added', 'open-text'])

// 共享菜谱详情也可由管理员查看，只有家庭账号能排餐。
const userStore = useUserStore()
const hasFamily = computed(() => Boolean(userStore.userInfo?.familyId))
const canAddToPlan = computed(() => hasFamily.value && props.showAddToPlan)

// v-model 包装
const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

// 详情 / 加载 / 失败状态
const loading = ref(false)
const loadFailed = ref(false)
const detail = ref(null)
let detailRequest = 0
const confirming = ref(false)
const notifying = ref(false)
// 加入计划弹窗
const addVisible = ref(false)

// 难度星级（1–5）：导入菜谱用 difficultyStars；管理端新建菜谱用 difficulty(1–3) 近似映射
const difficultyStars = computed(() => getRecipeStars(detail.value))
const difficultyLabel = computed(() => `难度 ${difficultyStars.value} 星，共 5 星`)
const methodLabel = computed(() => getRecipeMethodLabel(detail.value))
const kcal = computed(() => getRecipeKcal(detail.value))
const canNotify = computed(() => hasFamily.value && detail.value && !detail.value.wantNotified)
// B 站视频地址：BV/av 号都走 /video/ 路径
const videoUrl = computed(() =>
  detail.value?.videoBv ? `https://www.bilibili.com/video/${detail.value.videoBv}` : '',
)

/**
 * 拉取菜谱详情和当前成员的通知状态；更新抽屉的加载与失败状态。
 * @param {number|string} id 菜谱 id
 */
async function fetchDetail(id) {
  // 切菜、切家庭或关闭抽屉后，迟到的响应不得替换当前内容。
  const requestId = ++detailRequest
  loading.value = true
  loadFailed.value = false
  detail.value = null
  try {
    const data = await getRecipeDetail(id)
    if (requestId === detailRequest) detail.value = data
  } catch {
    // 错误提示由请求层统一弹出，这里只展示重试入口
    if (requestId === detailRequest) loadFailed.value = true
  } finally {
    if (requestId === detailRequest) loading.value = false
  }
}

// 重新打开同一道菜也确认后端状态，其他标签页已经发送时不会继续显示爱心。
watch(
  () => [props.modelValue, props.recipeId, userStore.userInfo?.familyId, userStore.userInfo?.id],
  ([open, id]) => {
    if (!open || !id) {
      detailRequest += 1
      addVisible.value = false
      return
    }
    fetchDetail(id)
  },
  { immediate: true },
)

/** 确认后发送通知；取消不发请求，失败不隐藏入口，成功同步当前详情。 */
async function confirmRecipeWant() {
  // 确认框尚未回应时也拦下重复点击；快照用于防止切菜或换家庭后误发。
  if (!canNotify.value || confirming.value || notifying.value) return
  const { id } = detail.value
  const familyId = userStore.userInfo.familyId
  const token = userStore.token
  const requestId = detailRequest
  confirming.value = true
  try {
    await ElMessageBox.confirm('通知家人想吃这道菜？', '想吃', {
      confirmButtonText: '通知家人',
      cancelButtonText: '取消',
    })
  } catch {
    // 取消或关闭不产生任何业务请求。
    return
  } finally {
    confirming.value = false
  }

  // 同一会话与同一详情仍在显示时，确认才有效。
  if (
    !visible.value ||
    requestId !== detailRequest ||
    token !== userStore.token ||
    familyId !== userStore.userInfo?.familyId
  )
    return

  notifying.value = true
  try {
    await notifyRecipeWant(id)
    if (token !== userStore.token || familyId !== userStore.userInfo?.familyId) return
    if (detail.value?.id === id) detail.value.wantNotified = true
    ElMessage.success('已通知家人')
  } catch {
    // 请求层负责错误提示；保留现有状态供重试。
  } finally {
    notifying.value = false
  }
}

/**
 * 打开 B 站视频做法：新窗口打开，避免离开当前页面
 * @param {string} url 视频地址
 */
function openVideo(url) {
  if (!url) return
  window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * 点击「文图做法」：把菜谱 id 交给父页面处理（父页面负责关闭抽屉 + 跳转 + 返回时恢复抽屉）
 * 说明：抽屉不能保持打开状态跨页，否则 Element Plus 会给 body 加滚动锁，导致文图页无法滚动
 */
function openTextPage() {
  if (!detail.value) return
  emit('open-text', detail.value.id)
}

/**
 * 加入计划成功后：通知父页面刷新
 * @param {object} item 新计划项
 */
function handleAdded(item) {
  emit('added', item)
}
</script>

<template>
  <!-- 底部抽屉：手机全宽，桌面限宽 960；高度随内容自适应，避免底部大片空白 -->
  <el-drawer
    v-model="visible"
    direction="btt"
    size="86%"
    :with-header="false"
    class="recipe-drawer"
  >
    <div class="recipe-drawer__body">
      <!-- 顶部操作条：拖拽提示 + 关闭按钮（避免关闭按钮悬浮到封面/内容上） -->
      <div class="recipe-drawer__topbar">
        <span class="recipe-drawer__handle" />
        <button
          class="recipe-drawer__close"
          type="button"
          aria-label="关闭"
          @click="visible = false"
        >
          <el-icon><Close /></el-icon>
        </button>
      </div>

      <!-- 加载中骨架 -->
      <el-skeleton v-if="loading" animated :rows="8" />

      <!-- 加载失败 -->
      <EmptyState
        v-else-if="loadFailed"
        description="菜谱详情加载失败，请稍后重试"
        action-text="重新加载"
        @action="fetchDetail(recipeId)"
      />

      <template v-else-if="detail">
        <!-- 头部：封面 + 标题/简介/标签/做法按钮 -->
        <header class="recipe-drawer__hero">
          <div class="recipe-drawer__cover">
            <img
              v-if="detail.cover"
              class="recipe-drawer__cover-img"
              :src="detail.cover"
              :alt="detail.title"
            />
            <span v-else class="recipe-drawer__cover-emoji">
              {{ detail.emoji || detail.title.slice(0, 1) }}
            </span>
          </div>

          <div class="recipe-drawer__info">
            <!-- 菜名旁的爱心是一次家庭通知，不是收藏开关。 -->
            <div class="recipe-drawer__title-row">
              <h2 class="recipe-drawer__title">{{ detail.title }}</h2>
              <!-- 只有家庭成员且本账号尚未为该菜发送通知时才显示。 -->
              <el-button
                v-if="canNotify"
                class="recipe-drawer__want"
                plain
                :loading="notifying"
                :disabled="confirming"
                @click="confirmRecipeWant"
              >
                <el-icon v-if="!notifying" aria-hidden="true">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path
                      d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"
                    />
                  </svg>
                </el-icon>
                {{ notifying ? '发送中' : '想吃' }}
              </el-button>
            </div>
            <p class="recipe-drawer__desc">{{ detail.description }}</p>

            <!-- 分开呈现分类、真实做法和耗时；难度用可读的只读星级。 -->
            <div class="recipe-drawer__tags">
              <el-tag type="info" effect="plain" round>
                {{ detail.dishCategoryName || detail.categoryName }}
              </el-tag>
              <!-- 做法与菜品分类同名时（如「汤羹」）只显示一个，避免标签重复 -->
              <el-tag v-if="methodLabel" type="success" effect="plain" round>
                {{ methodLabel }}
              </el-tag>
              <el-tag v-if="detail.timeMin" type="info" effect="plain" round>
                {{ detail.timeMin }} 分钟
              </el-tag>
            </div>
            <div class="recipe-drawer__rating">
              <span aria-hidden="true">难度</span>
              <el-rate :model-value="difficultyStars" disabled :aria-label="difficultyLabel" />
            </div>

            <!-- 做法入口：文图做法跳独立页面，视频做法新窗口打开 B 站 -->
            <div class="recipe-drawer__actions">
              <el-tooltip :disabled="Boolean(detail.hasText)" content="该菜谱暂无文图做法">
                <el-button :disabled="!detail.hasText" @click="openTextPage">文图做法</el-button>
              </el-tooltip>
              <el-tooltip :disabled="Boolean(detail.hasVideo)" content="该菜谱暂无视频做法">
                <el-button
                  type="primary"
                  plain
                  :disabled="!detail.hasVideo"
                  @click="openVideo(videoUrl)"
                >
                  视频做法（B 站）
                </el-button>
              </el-tooltip>
            </div>
          </div>
        </header>

        <!-- 关闭抽屉时卸载仪表盘；没有热量时不给图表一个虚假的 0。 -->
        <div class="recipe-drawer__details">
          <section class="recipe-drawer__section" aria-label="热量">
            <h3 class="recipe-drawer__section-title">菜谱预估热量</h3>
            <RecipeCaloriesGauge v-if="visible && kcal !== null" :kcal="kcal" />
            <p v-else-if="kcal === null" class="recipe-drawer__section-hint">暂无热量数据</p>
          </section>

          <!-- 食材清单：只展示名称（验收意见：不显示份量） -->
          <section class="recipe-drawer__section">
            <h3 class="recipe-drawer__section-title">
              食材清单
              <span class="recipe-drawer__section-hint"
                >（{{ detail.ingredients.length }} 项）</span
              >
            </h3>
            <ul class="recipe-drawer__ingredients">
              <li
                v-for="(ingredient, index) in detail.ingredients"
                :key="`${ingredient.name}-${index}`"
                class="recipe-drawer__ingredient"
              >
                {{ ingredient.name }}
              </li>
            </ul>
          </section>
        </div>

        <!-- 计划内的菜可关掉重复加入入口，文图和视频仍保留。 -->
        <footer v-if="canAddToPlan" class="recipe-drawer__footer">
          <el-button type="primary" @click="addVisible = true">加入本周计划</el-button>
        </footer>
      </template>
    </div>

    <!-- 加入计划弹窗：append-to-body 避免被抽屉层级盖住 -->
    <AddPlanItemDialog
      v-if="canAddToPlan"
      v-model="addVisible"
      :recipe="detail"
      @added="handleAdded"
    />
  </el-drawer>
</template>

<style scoped lang="scss">
// 抽屉容器：桌面限宽 960 居中、手机全宽；高度改 auto 避免短内容留大片空白
:global(.recipe-drawer.el-drawer) {
  max-width: 960px;
  height: auto !important;
  max-height: 92vh;
  margin: 0 auto;
  border-radius: $radius-lg $radius-lg 0 0;
}

// 抽屉内容：纵向排布；内容过多时内部滚动，而不是撑出空白
.recipe-drawer__body {
  display: flex;
  flex-direction: column;
  gap: $spacing-lg;
  max-height: calc(92vh - 48px);
  padding-bottom: calc(#{$spacing-md} + env(safe-area-inset-bottom));
  overflow-y: auto;
}

// 顶部操作条：拖拽提示居中、关闭按钮靠右
.recipe-drawer__topbar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 20px;
  margin-top: -$spacing-sm;
  background-color: $bg-white;
}

// 拖拽提示条：移动端 bottom sheet 视觉习惯
.recipe-drawer__handle {
  width: 36px;
  height: 4px;
  background-color: $border-color;
  border-radius: 2px;
}

// 关闭按钮：固定在操作条右侧，不覆盖内容
.recipe-drawer__close {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  font-size: 16px;
  color: $text-regular;
  cursor: pointer;
  background-color: $bg-page;
  border: none;
  border-radius: 50%;
}

// 头部：封面 + 信息两列（手机自动换行）
.recipe-drawer__hero {
  display: flex;
  gap: $spacing-lg;
}

// 封面：4:3 固定宽度
.recipe-drawer__cover {
  flex-shrink: 0;
  width: 260px;
  height: 195px;
  overflow: hidden;
  border-radius: $radius-md;
  background: linear-gradient(
    135deg,
    $color-primary-dark 0%,
    $color-primary 60%,
    $color-primary-light 100%
  );
}

// 封面图：铺满不变形
.recipe-drawer__cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

// 无图占位：大号 emoji/首字
.recipe-drawer__cover-emoji {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 56px;
  color: $bg-white;
}

// 信息区：纵向排列
.recipe-drawer__info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: $spacing-sm;
  min-width: 0;
}

// 菜名与单次通知操作各自占位，长菜名可换行。
.recipe-drawer__title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: $spacing-sm;
}

// 固定按钮宽度，等待发送时不让标题跳动。
.recipe-drawer__want {
  flex: none;
  min-width: 88px;
  min-height: 44px;
  color: $color-primary;

  // Element Plus 用 span 包住默认插槽，间距应加在图标本身。
  .el-icon {
    margin-right: $spacing-xs;
  }
}

// 难度独立于分类标签；星星只供读取。
.recipe-drawer__rating {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  color: $text-regular;
  font-size: $font-size-sm;

  // 用主题强调色显示已填星级，避免亮色在白底不易辨认。
  :deep(.el-rate) {
    --el-rate-fill-color: #{$color-accent};

    height: auto;
  }
}

// 大屏把热量与食材并排，避免延长抽屉；小屏回到单列。
.recipe-drawer__details {
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(0, 2fr);
  gap: $spacing-md;
}

// 菜名
.recipe-drawer__title {
  font-size: $font-size-lg;
  color: $text-primary;
  overflow-wrap: anywhere;
}

// 简介：完整展示（验收意见：不截断）
.recipe-drawer__desc {
  font-size: $font-size-sm;
  line-height: 1.7;
  color: $text-regular;
}

// 标签行：圆角标签 + 统一间距
.recipe-drawer__tags {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-xs;
}

// 做法按钮行
.recipe-drawer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;
  margin-top: $spacing-xs;
}

// 通用分节
.recipe-drawer__section {
  display: flex;
  flex-direction: column;
  gap: $spacing-sm;
}

// 分节标题
.recipe-drawer__section-title {
  font-size: $font-size-md;
  font-weight: 600;
  color: $text-primary;
}

// 分节标题后的数量提示
.recipe-drawer__section-hint {
  font-size: $font-size-xs;
  font-weight: 400;
  color: $text-secondary;
}

// 食材清单：flex 换行成 chips
.recipe-drawer__ingredients {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;
}

// 单个食材 chip：只显示名称
.recipe-drawer__ingredient {
  padding: $spacing-xs $spacing-sm;
  font-size: $font-size-sm;
  color: $text-regular;
  background-color: $bg-page;
  border-radius: $radius-sm;
}

// 底部操作栏：跟在内容后面（非 sticky，避免短内容出现大片空白）
.recipe-drawer__footer {
  display: flex;
  justify-content: flex-end;
  padding-top: $spacing-md;
  border-top: 1px solid $border-color-light;
}

// 手机断点：头部改为纵向、封面全宽、按钮占满一行
@media (max-width: $bp-mobile) {
  // 手机优先逐组阅读，两区不争抢有限宽度。
  .recipe-drawer__details {
    grid-template-columns: minmax(0, 1fr);
  }
  .recipe-drawer__hero {
    flex-direction: column;
  }

  .recipe-drawer__cover {
    width: 100%;
    height: 200px;
  }

  .recipe-drawer__actions :deep(.el-button) {
    flex: 1;
  }

  .recipe-drawer__footer :deep(.el-button) {
    flex: 1;
  }
}
</style>
