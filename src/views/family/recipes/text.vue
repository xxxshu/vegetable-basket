<!--
  菜谱文图做法页（R3 验收整改）
  - 独立页面展示 HowToCook 整理的文图做法（抽屉只做入口，不再内嵌长文）
  - 排版：标题/封面/简介/标签 + 分章节正文（标题、段落、有序/无序列表、表格）
  - 原始结尾固定语已在构建期过滤，不会出现在页面上
-->
<script setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { getRecipeDetail } from '@/api/recipe'
import EmptyState from '@/components/EmptyState.vue'
import { getRecipeKcal, getRecipeMethodLabel, getRecipeStars } from '@/utils/recipeDisplay'

// 组件名显式声明为多单词（文件名 text.vue 由路由使用，避免 lint 多单词告警）
defineOptions({ name: 'RecipeTextPage' })

const route = useRoute()
const router = useRouter()

// 详情 / 加载 / 失败状态
const loading = ref(false)
const loadFailed = ref(false)
const detail = ref(null)

// 难度星级（1–5）：与管理端新建菜谱的 difficulty(1–3) 兜底映射
const difficultyStars = computed(() => getRecipeStars(detail.value))
const difficultyLabel = computed(() => `难度 ${difficultyStars.value} 星，共 5 星`)
const methodLabel = computed(() => getRecipeMethodLabel(detail.value))
const kcal = computed(() => getRecipeKcal(detail.value))
// 来源只允许已知的计划入口，直接打开文图页时仍回菜谱库。
const backRoute = computed(() => {
  if (route.query.from === 'plan-week' || route.query.from === 'plan') return 'PlanWeek'
  if (route.query.from === 'plan-current') return 'PlanCurrent'
  return 'Recipes'
})
const backText = computed(() => (backRoute.value === 'Recipes' ? '返回菜谱' : '返回计划'))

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

// 首次进入 + 路由参数变化时重新加载
watch(
  () => route.params.id,
  (id) => {
    if (id) fetchDetail(id)
  },
  { immediate: true },
)

/** 按来路返回已知业务页，不把 query 当作任意跳转地址。 */
function goBack() {
  router.push({ name: backRoute.value })
}
</script>

<template>
  <section class="recipe-text-page">
    <!-- 页头由本页拥有：标题与原 extra 操作保持对应 -->
    <header class="page-heading">
      <h1 class="page-title">文图做法</h1>
      <div class="page-actions">
        <el-button @click="goBack">{{ backText }}</el-button>
      </div>
    </header>

    <!-- 加载中骨架 -->
    <el-skeleton v-if="loading" animated :rows="10" />

    <!-- 加载失败 -->
    <EmptyState
      v-else-if="loadFailed"
      description="菜谱加载失败，请稍后重试"
      action-text="重新加载"
      @action="fetchDetail(route.params.id)"
    />

    <!-- 没有文图内容时给出空态（例如只有视频的 cook 菜谱） -->
    <EmptyState
      v-else-if="detail && !detail.hasText"
      description="该菜谱暂无文图做法，可以回到详情抽屉看视频做法"
      :action-text="backText"
      @action="goBack"
    />

    <!-- 正文 -->
    <article v-else-if="detail" class="text-page">
      <!-- 头部：封面 + 标题/简介/标签 -->
      <header class="text-page__hero">
        <div class="text-page__cover">
          <img
            v-if="detail.cover"
            class="text-page__cover-img"
            :src="detail.cover"
            :alt="detail.title"
          />
          <span v-else class="text-page__cover-emoji">
            {{ detail.emoji || detail.title.slice(0, 1) }}
          </span>
        </div>

        <div class="text-page__info">
          <h2 class="text-page__title">{{ detail.title }}</h2>
          <p class="text-page__desc">{{ detail.description }}</p>
          <div class="text-page__tags">
            <el-tag type="info" effect="plain" round>
              {{ detail.dishCategoryName || detail.categoryName }}
            </el-tag>
            <!-- 做法与菜品分类同名时只显示一个，避免标签重复 -->
            <el-tag v-if="methodLabel" type="success" effect="plain" round>
              {{ methodLabel }}
            </el-tag>
            <el-tag v-if="kcal !== null" type="info" effect="plain" round>
              预估 {{ kcal }} kcal
            </el-tag>
            <el-tag v-if="detail.timeMin" type="info" effect="plain" round>
              {{ detail.timeMin }} 分钟
            </el-tag>
          </div>
          <!-- 和抽屉沿用同一难度值，文图页不重复加载热量图。 -->
          <el-rate :model-value="difficultyStars" disabled :aria-label="difficultyLabel" />
        </div>
      </header>

      <!-- 分章节正文：标题 / 段落 / 列表 / 表格 -->
      <section
        v-for="(section, sectionIndex) in detail.sections"
        :key="sectionIndex"
        class="text-page__section"
      >
        <h2 class="text-page__section-title">{{ section.title }}</h2>
        <!-- 接口返回结构化正文，用普通模板逐块渲染，不把原文当 HTML 注入。 -->
        <template v-for="(block, blockIndex) in section.blocks" :key="blockIndex">
          <h3 v-if="block.type === 'heading'" class="text-page__heading">{{ block.text }}</h3>
          <p v-else-if="block.type === 'paragraph'" class="text-page__paragraph">
            {{ block.text }}
          </p>
          <!-- 有序列表：操作步骤（保留序号） -->
          <ol v-else-if="block.type === 'list' && block.ordered" class="text-page__list">
            <li v-for="(item, itemIndex) in block.items" :key="itemIndex">{{ item }}</li>
          </ol>
          <!-- 无序列表：原料/工具等（保留圆点） -->
          <ul v-else-if="block.type === 'list'" class="text-page__list text-page__list--bullet">
            <li v-for="(item, itemIndex) in block.items" :key="itemIndex">{{ item }}</li>
          </ul>
          <!-- 配方表由表头和数据行组成，保留原有的行列关系。 -->
          <table v-else-if="block.type === 'table'" class="text-page__table">
            <thead>
              <tr>
                <th v-for="(cell, cellIndex) in block.header" :key="cellIndex">{{ cell }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, rowIndex) in block.rows" :key="rowIndex">
                <td v-for="(cell, cellIndex) in row" :key="cellIndex">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </section>

      <!-- 本地/管理端自建菜谱没有 Markdown 分节：用结构化步骤兜底 -->
      <section
        v-if="detail.sections.length === 0 && detail.steps.length > 0"
        class="text-page__section"
      >
        <h2 class="text-page__section-title">烹饪步骤</h2>
        <ol class="text-page__list">
          <li v-for="step in detail.steps" :key="step.id">{{ step.content }}</li>
        </ol>
      </section>
    </article>
  </section>
</template>

<style scoped lang="scss">
// 文图阅读不需要宽幅表格布局；页头和正文共享同一阅读边缘。
.recipe-text-page {
  max-width: 860px;
  margin: 0 auto;
}

// 正文整体：限制阅读宽度并居中，提升长文可读性
.text-page {
  display: flex;
  flex-direction: column;
  gap: $spacing-xl;
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
}

// 头部：封面 + 信息
.text-page__hero {
  display: flex;
  gap: $spacing-lg;
  padding-bottom: $spacing-lg;
  border-bottom: 1px solid $border-color-light;
}

// 封面
.text-page__cover {
  flex-shrink: 0;
  width: 280px;
  height: 210px;
  overflow: hidden;
  border-radius: $radius-md;
  background-color: $color-primary;
}

// 封面图
.text-page__cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

// 无图占位
.text-page__cover-emoji {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 64px;
  color: $bg-white;
}

// 信息区
.text-page__info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: $spacing-sm;
  min-width: 0;
}

// 菜名
.text-page__title {
  font-size: $font-size-xl;
  line-height: 1.3;
  color: $text-primary;
}

// 简介
.text-page__desc {
  font-size: $font-size-sm;
  line-height: 1.8;
  color: $text-regular;
}

// 标签行
.text-page__tags {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-xs;
}

// 分章节
.text-page__section {
  display: flex;
  flex-direction: column;
  gap: $spacing-sm;
}

// 章节标题（HowToCook 原始 H2）
.text-page__section-title {
  padding-bottom: $spacing-xs;
  font-size: $font-size-lg;
  color: $color-primary-dark;
  border-bottom: 2px solid rgba($color-primary, 0.25);
}

// 小标题（原始 H3）
.text-page__heading {
  font-size: $font-size-md;
  font-weight: 600;
  color: $text-primary;
}

// 段落：长文行高放大
.text-page__paragraph {
  font-size: $font-size-base;
  line-height: 1.9;
  color: $text-regular;
}

// 列表：恢复序号/圆点
.text-page__list {
  display: flex;
  flex-direction: column;
  gap: $spacing-xs;
  padding-left: $spacing-lg;
  font-size: $font-size-base;
  line-height: 1.9;
  color: $text-regular;
  list-style: decimal;
}

// 无序列表（原料/工具）：圆点 + 更紧凑
.text-page__list--bullet {
  list-style: disc;

  li::marker {
    color: $color-primary;
  }
}

// 表格：边框 + 斑马纹
.text-page__table {
  width: 100%;
  overflow-wrap: anywhere;
  font-size: $font-size-sm;
  border-collapse: collapse;

  th,
  td {
    padding: $spacing-xs $spacing-sm;
    text-align: left;
    border: 1px solid $border-color-light;
  }

  th {
    color: $text-primary;
    background-color: $bg-page;
  }

  tbody tr:nth-child(even) {
    background-color: rgba($bg-page, 0.6);
  }
}

// 手机断点：头部纵向、封面全宽、标题缩小
@media (max-width: $bp-mobile) {
  .text-page__hero {
    flex-direction: column;
  }

  .text-page__cover {
    width: 100%;
    height: 200px;
  }

  .text-page__title {
    font-size: $font-size-lg;
  }
}
</style>
