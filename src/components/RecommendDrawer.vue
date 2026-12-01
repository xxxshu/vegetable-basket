<!--
  智能配菜抽屉（S10）
  - 打开时并行请求「推荐结果」与「本周计划」：推荐由后端基于真实数据加权计算
  - Top7 卡片：菜谱卡 + 推荐分 + 1~2 条可读理由 + 每份成本
  - 「加入计划」弹小窗选日期/餐次/份数，默认本周第一个空餐次，确认后写入一周计划
  - 算法本体在 utils/recommend.js（纯函数），本组件只负责展示与交互
-->
<script setup>
import { computed, ref, watch } from 'vue'

import { getRecommendations } from '@/api/recommend'
import AddPlanItemDialog from '@/components/AddPlanItemDialog.vue'
import EmptyState from '@/components/EmptyState.vue'
import RecipeCard from '@/components/RecipeCard.vue'
import { formatMoney } from '@/utils/format'

const props = defineProps({
  // 抽屉显示状态（v-model）
  modelValue: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'added', 'view-detail'])

// 抽屉 v-model：内部关闭时通知父组件
const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

// 推荐列表 / 加载状态
const loading = ref(false)
const list = ref([])

// 加入计划：共享弹窗（R3 从本组件抽取到 AddPlanItemDialog）
const addVisible = ref(false)
const selectedRecipe = ref(null)

/**
 * 加载推荐结果
 * 副作用：更新 loading / list
 */
async function loadRecommendations() {
  loading.value = true
  try {
    list.value = await getRecommendations()
  } catch {
    // 失败提示由请求层统一弹出，这里只保证不残留旧数据
    list.value = []
  } finally {
    loading.value = false
  }
}

// 抽屉每次打开时重新拉取：冰箱/预算/计划可能已变化，推荐结果要跟着更新
watch(
  () => props.modelValue,
  (open) => {
    if (open) loadRecommendations()
  },
)

/**
 * 打开「加入计划」弹窗
 * @param {object} recipe 推荐菜谱摘要
 */
function openAddDialog(recipe) {
  selectedRecipe.value = recipe
  addVisible.value = true
}

/**
 * 查看推荐菜谱详情：交给父页面处理（R4 计划页会用 RecipeDetailDrawer 承接）
 * @param {object} recipe 菜谱摘要
 */
function goDetail(recipe) {
  visible.value = false
  emit('view-detail', recipe)
}
</script>

<template>
  <!-- 推荐抽屉：桌面宽 640，手机自动限制到视口宽度 -->
  <el-drawer v-model="visible" title="智能配菜" size="640px" class="recommend-drawer">
    <!-- 算法说明：答辩/面试时能直接解释"为什么是这些菜" -->
    <p class="recommend__intro">
      按「冰箱命中 ×3 + 预算 ×2 + 营养缺口 ×2 + 难度 ×1」加权打分；忌口命中一票否决。
      规则可解释、不接大模型，每道菜都给出推荐理由。
    </p>

    <!-- 推荐列表：每项一张菜谱卡 + 分数 + 理由 + 操作 -->
    <div v-loading="loading" class="recommend__list">
      <article v-for="(item, index) in list" :key="item.recipe.id" class="recommend__item">
        <!-- 排名徽标：Top7 序号 -->
        <span class="recommend__rank">{{ index + 1 }}</span>

        <!-- 菜谱卡：复用 S4 的 RecipeCard（R3 起卡片不再带收藏按钮） -->
        <div class="recommend__card">
          <RecipeCard :recipe="item.recipe" @click="goDetail(item.recipe)" />
        </div>

        <!-- 推荐信息：分数 / 理由 / 成本 / 操作 -->
        <div class="recommend__info">
          <div class="recommend__title-row">
            <span class="recommend__title">{{ item.recipe.title }}</span>
            <el-tag type="success" size="small" effect="plain">推荐分 {{ item.score }}</el-tag>
          </div>

          <!-- 1~2 条可读理由（冰箱命中 / 营养缺口 / 预算 / 难度） -->
          <ul class="recommend__reasons">
            <li v-for="reason in item.reasons" :key="reason">{{ reason }}</li>
          </ul>

          <p class="recommend__meta">
            {{
              item.costPerServingFen === null || item.costPerServingFen === undefined
                ? '成本未知'
                : '每份成本约 ' + formatMoney(item.costPerServingFen)
            }}
            · 冰箱命中
            {{ item.scoreDetail.stockHits }} 种
          </p>

          <div class="recommend__actions">
            <el-button size="small" @click="goDetail(item.recipe)">查看详情</el-button>
            <el-button size="small" type="primary" @click="openAddDialog(item.recipe)">
              加入计划
            </el-button>
          </div>
        </div>
      </article>

      <!-- 空态：没有可推荐菜谱时给出引导 -->
      <EmptyState
        v-if="!loading && list.length === 0"
        description="暂时没有可推荐的菜谱，先去菜谱库看看或调整家庭设置"
      />
    </div>

    <!-- 底部权重说明：方便答辩时讲清打分口径 -->
    <template #footer>
      <p class="recommend__footer">
        权重：冰箱命中 3 · 预算匹配 2 · 营养缺口 2 · 难度 1；忌口命中一票否决
      </p>
    </template>
  </el-drawer>

  <!-- 加入计划弹窗：R3 起复用共享组件 AddPlanItemDialog -->
  <AddPlanItemDialog
    v-model="addVisible"
    :recipe="selectedRecipe"
    use-family-servings
    @added="emit('added')"
  />
</template>

<style scoped lang="scss">
// 抽屉容器：手机限制到视口宽度（el-drawer 会被 teleport，用 :global 精准限定）
:global(.recommend-drawer.el-drawer) {
  max-width: 100vw;
}

// 算法说明：浅色底 + 小字，弱化但可读
.recommend__intro {
  padding: $spacing-sm $spacing-md;
  margin-bottom: $spacing-md;
  font-size: $font-size-sm;
  line-height: 1.6;
  color: $text-regular;
  background-color: rgba($color-primary, 0.06);
  border-radius: $radius-sm;
}

// 推荐列表：纵向排列，加载时保持最小高度避免抖动
.recommend__list {
  display: flex;
  flex-direction: column;
  min-height: 240px;
}

// 单条推荐：排名 + 菜谱卡 + 信息三列
.recommend__item {
  display: flex;
  gap: $spacing-md;
  padding: $spacing-md 0;
  border-top: 1px solid $border-color-light;
}

// 排名徽标：圆形数字，主色底
.recommend__rank {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  margin-top: $spacing-xs;
  font-size: $font-size-sm;
  font-weight: 700;
  color: $bg-white;
  background-color: $color-primary;
  border-radius: 50%;
}

// 菜谱卡：抽屉内固定宽度，保证三列排版稳定
.recommend__card {
  flex-shrink: 0;
  width: 180px;
}

// 右侧信息区：纵向排列
.recommend__info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: $spacing-xs;
  min-width: 0;
}

// 标题行：菜名 + 推荐分标签
.recommend__title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $spacing-sm;
}

// 菜名：加粗单行省略
.recommend__title {
  overflow: hidden;
  font-size: $font-size-md;
  font-weight: 600;
  color: $text-primary;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// 推荐理由列表：去掉默认列表样式，前面加小圆点
.recommend__reasons {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: $spacing-md;
  font-size: $font-size-sm;
  line-height: 1.5;
  color: $text-regular;
  list-style: disc;
}

// 成本 / 冰箱命中：辅助信息
.recommend__meta {
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 操作按钮行
.recommend__actions {
  display: flex;
  gap: $spacing-sm;
  margin-top: $spacing-xs;
}

// 底部权重说明：小字居中
.recommend__footer {
  font-size: $font-size-xs;
  color: $text-secondary;
  text-align: center;
}

// 手机断点：推荐项纵向排列，菜谱卡占满宽度；菜名在卡片里已展示，隐藏信息区重复标题
@media (max-width: $bp-mobile) {
  .recommend__item {
    flex-direction: column;
  }

  .recommend__card {
    width: 100%;
  }

  .recommend__title {
    display: none;
  }
}
</style>
