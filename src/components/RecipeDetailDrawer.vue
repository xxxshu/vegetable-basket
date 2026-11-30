<!--
  菜谱详情抽屉（R3 重构 + 验收整改）
  - 底部弹出：手机全屏宽度，桌面限宽 960px 居中；高度随内容自适应（无大片空白）
  - 内容：封面/emoji、完整简介、美化标签、食材名称清单、做法入口
  - 「文图做法」跳转独立详情页 /recipes/:id/text；「视频做法」新窗口打开 B 站
  - 底部操作：加入本周计划（收藏功能已按验收意见移除）
-->
<script setup>
import { computed, ref, watch } from 'vue'
import { Close } from '@element-plus/icons-vue'

import { getRecipeDetail } from '@/api/recipe'
import AddPlanItemDialog from '@/components/AddPlanItemDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import { useUserStore } from '@/stores'

const props = defineProps({
  // 抽屉显隐（v-model）
  modelValue: { type: Boolean, default: false },
  // 要查看的菜谱 id
  recipeId: { type: [Number, String], default: null },
})

const emit = defineEmits(['update:modelValue', 'added', 'open-text'])

// 共享菜谱详情也可由管理员查看，只有家庭账号能排餐。
const userStore = useUserStore()
const hasFamily = computed(() => Boolean(userStore.userInfo?.familyId))

// v-model 包装
const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

// 详情 / 加载 / 失败状态
const loading = ref(false)
const loadFailed = ref(false)
const detail = ref(null)
// 加入计划弹窗
const addVisible = ref(false)

// 难度星级（1–5）：导入菜谱用 difficultyStars；管理端新建菜谱用 difficulty(1–3) 近似映射
const difficultyStars = computed(() => {
  const stars = Number(detail.value?.difficultyStars)
  if (stars >= 1 && stars <= 5) return stars
  return [2, 3, 4][(Number(detail.value?.difficulty) || 1) - 1] || 2
})
// 难度标签文案：例「难度(3/5)：★★★」
const difficultyText = computed(
  () => `难度(${difficultyStars.value}/5)：${'★'.repeat(difficultyStars.value)}`,
)
// B 站视频地址：BV/av 号都走 /video/ 路径
const videoUrl = computed(() =>
  detail.value?.videoBv ? `https://www.bilibili.com/video/${detail.value.videoBv}` : '',
)

/**
 * 拉取菜谱详情
 * @param {number|string} id 菜谱 id
 */
async function fetchDetail(id) {
  loading.value = true
  loadFailed.value = false
  detail.value = null
  try {
    detail.value = await getRecipeDetail(id)
  } catch {
    // 错误提示由请求层统一弹出，这里只展示重试入口
    loadFailed.value = true
  } finally {
    loading.value = false
  }
}

// 打开时按 id 加载；同一条菜谱重新打开（例如从文图页返回）时复用已加载详情，避免闪加载
watch(
  () => [props.modelValue, props.recipeId],
  ([open, id]) => {
    if (!open || !id) return
    if (detail.value && Number(detail.value.id) === Number(id)) return
    fetchDetail(id)
  },
)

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
            <h2 class="recipe-drawer__title">{{ detail.title }}</h2>
            <p class="recipe-drawer__desc">{{ detail.description }}</p>

            <!-- 标签：菜品分类 / 做法 / 难度星级 / 热量 / 耗时（不再显示来源标签） -->
            <div class="recipe-drawer__tags">
              <el-tag type="info" effect="plain" round>
                {{ detail.dishCategoryName || detail.categoryName }}
              </el-tag>
              <!-- 做法与菜品分类同名时（如「汤羹」）只显示一个，避免标签重复 -->
              <el-tag
                v-if="
                  detail.method &&
                  detail.method !== (detail.dishCategoryName || detail.categoryName)
                "
                type="success"
                effect="plain"
                round
              >
                {{ detail.method }}
              </el-tag>
              <el-tag type="warning" effect="plain" round>{{ difficultyText }}</el-tag>
              <el-tag v-if="detail.calories" type="info" effect="plain" round>
                {{ detail.calories }} kcal
              </el-tag>
              <el-tag v-if="detail.timeMin" type="info" effect="plain" round>
                {{ detail.timeMin }} 分钟
              </el-tag>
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

        <!-- 食材清单：只展示名称（验收意见：不显示份量） -->
        <section class="recipe-drawer__section">
          <h3 class="recipe-drawer__section-title">
            食材清单
            <span class="recipe-drawer__section-hint">（{{ detail.ingredients.length }} 项）</span>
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

        <!-- 底部操作：加入本周计划（收藏已移除） -->
        <footer v-if="hasFamily" class="recipe-drawer__footer">
          <el-button type="primary" @click="addVisible = true">加入本周计划</el-button>
        </footer>
      </template>
    </div>

    <!-- 加入计划弹窗：append-to-body 避免被抽屉层级盖住 -->
    <AddPlanItemDialog
      v-if="hasFamily"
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

// 菜名
.recipe-drawer__title {
  font-size: $font-size-lg;
  color: $text-primary;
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
