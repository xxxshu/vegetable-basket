<!--
  菜谱列表（R3 重构 + keep-alive 状态保留）
  - 数据源：HowToCook + cook 导入目录（共 1019 道）
  - 筛选：关键词（防抖）/ 菜品分类 / 难度 / 排序 + Switch「现有食材可做」
  - 卡片：图片或 emoji、菜名、难度/热量/耗时/视频标记；点击弹出底部详情抽屉
  - 详情：RecipeDetailDrawer（文图做法独立页 / 视频做法 / 加入计划）
  - 本页被 keep-alive 缓存：从文图做法页返回时保留筛选、页码、当前抽屉
-->
<script setup>
import { computed, nextTick, onActivated, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { getCategories } from '@/api/dict'
import { getRecipeList } from '@/api/recipe'
import EmptyState from '@/components/EmptyState.vue'
import RecipeCard from '@/components/RecipeCard.vue'
import RecipeDetailDrawer from '@/components/RecipeDetailDrawer.vue'
import SearchForm from '@/components/SearchForm.vue'
import { useDebounce } from '@/composables/useDebounce'
import { useUserStore } from '@/stores'
import { DIFFICULTY, FAMILY_RECIPE_METHODS } from '@/utils/constants'

// 组件名用于 keep-alive 缓存：从文图做法页返回时保留筛选/页码/详情抽屉状态
defineOptions({ name: 'RecipeListPage' })

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
// 管理员可浏览共享菜谱，冰箱相关筛选只对有家庭的账号开放。
const hasFamily = computed(() => Boolean(userStore.userInfo?.familyId))

// 筛选条件：ref 对象便于 SearchForm 通过 v-model 整体同步
const filters = ref({
  keyword: '',
  method: '',
  dishCategoryId: '',
  difficulty: '',
  sort: 'default',
})
// 「现有食材可做」开关：开启后只请求主料都在冰箱里的菜谱（后端参数 stockOnly）
const stockOnly = ref(false)

// 排序选项：与后端 sort 契约一致
const sortOptions = [
  { label: '默认排序', value: 'default' },
  { label: '耗时从短到长', value: 'time-asc' },
  { label: '耗时从长到短', value: 'time-desc' },
  { label: '热量从低到高', value: 'calories-asc' },
  { label: '热量从高到低', value: 'calories-desc' },
]
// 家庭菜谱只列真实做法；同名的「主食」「其他」仍可在菜品分类筛选。
const methodOptions = FAMILY_RECIPE_METHODS.map((name) => ({ label: name, value: name }))
// 难度选项
const difficultyOptions = DIFFICULTY.map((name, index) => ({ label: name, value: index + 1 }))
// 菜品分类选项：来自接口（type='dish'），异步加载
const dishCategoryOptions = ref([])

// 搜索表单配置：菜品分类选项异步就绪后自动更新
const filterFields = computed(() => [
  {
    type: 'input',
    label: '关键词',
    prop: 'keyword',
    placeholder: '搜索菜名 / 简介',
    width: '220px',
  },
  { type: 'select', label: '烹饪方式', prop: 'method', options: methodOptions, width: '130px' },
  {
    type: 'select',
    label: '菜品分类',
    prop: 'dishCategoryId',
    options: dishCategoryOptions.value,
    width: '120px',
  },
  { type: 'select', label: '难度', prop: 'difficulty', options: difficultyOptions, width: '110px' },
  { type: 'select', label: '排序', prop: 'sort', options: sortOptions, width: '150px' },
])

// 列表数据与加载状态
const list = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(12)
const loading = ref(false)
const loadFailed = ref(false)
let listRequest = 0
let listReady = false

// 详情抽屉：当前查看的菜谱 id
const drawerVisible = ref(false)
const activeRecipeId = ref(null)
// 从文图页返回时要自动恢复的抽屉菜谱 id（跳转前先关抽屉，避免 body 滚动锁带到文图页）
const pendingTextRecipeId = ref(null)
// 进入文图页前的页面滚动位置：keep-alive 只保留组件状态，window.scrollY 需要手动记录/恢复
let savedListScrollTop = 0

/**
 * 拉取当前条件下的菜谱列表
 * 副作用：更新 list / total / loading / loadFailed
 */
async function fetchList() {
  // 防抖搜索、切页和从「我的」返回可能交错，旧响应不能盖掉最新结果。
  const requestId = ++listRequest
  loading.value = true
  loadFailed.value = false
  try {
    const data = await getRecipeList({
      ...filters.value,
      stockOnly: stockOnly.value ? 1 : '',
      page: page.value,
      pageSize: pageSize.value,
    })
    if (requestId !== listRequest) return
    list.value = data.list
    total.value = data.total
  } catch {
    // 错误提示已由 request.js 响应拦截器统一弹出，这里只负责展示重试入口
    if (requestId !== listRequest) return
    list.value = []
    total.value = 0
    loadFailed.value = true
  } finally {
    if (requestId === listRequest) loading.value = false
  }
}

/** 加载菜品分类字典（失败不阻塞列表，筛选下拉为空即可） */
async function loadDishCategories() {
  try {
    const categories = await getCategories({ type: 'dish' })
    dishCategoryOptions.value = categories.map((item) => ({ label: item.name, value: item.id }))
  } catch {
    dishCategoryOptions.value = []
  }
}

// 关键词防抖 300ms：连续输入只发最后一次请求（手写防抖见 composables/useDebounce.js）
const { run: runSearch, cancel: cancelSearch } = useDebounce(() => {
  page.value = 1
  fetchList()
}, 300)

/**
 * 监听筛选条件变化：
 * - 只有关键词变化 → 走防抖（避免每敲一个字就请求）
 * - 其它条件变化 → 立即重置到第 1 页并请求（并取消未执行的防抖）
 */
watch(
  () => ({ ...filters.value }),
  (next, prev) => {
    const onlyKeywordChanged =
      next.keyword !== prev.keyword &&
      next.method === prev.method &&
      next.dishCategoryId === prev.dishCategoryId &&
      next.difficulty === prev.difficulty &&
      next.sort === prev.sort

    if (onlyKeywordChanged) {
      runSearch()
      return
    }
    cancelSearch()
    page.value = 1
    fetchList()
  },
)

// 切换「现有食材可做」：取消未执行防抖，回到第 1 页重新请求
watch(stockOnly, () => {
  cancelSearch()
  page.value = 1
  fetchList()
})

/** 回车立即搜索：取消防抖计时器，立刻按当前条件请求 */
function handleSearchNow() {
  cancelSearch()
  page.value = 1
  fetchList()
}

/**
 * 清空全部筛选条件：回到默认值并关闭「现有食材可做」
 * （由 watch 统一处理"回到第 1 页 + 重新请求"）
 */
function handleClearFilters() {
  cancelSearch()
  stockOnly.value = false
  filters.value = {
    keyword: '',
    method: '',
    dishCategoryId: '',
    difficulty: '',
    sort: 'default',
  }
}

/** 翻页：请求新页数据并回到页面顶部 */
function handlePageChange() {
  fetchList()
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

/** 修改每页条数：回到第 1 页重新请求 */
function handleSizeChange() {
  page.value = 1
  fetchList()
}

/**
 * 打开菜谱详情抽屉（替代原来的 /recipes/:id 路由页）
 * @param {object} recipe 菜谱摘要
 */
function openDetail(recipe) {
  activeRecipeId.value = recipe.id
  drawerVisible.value = true
}

/**
 * 详情抽屉点击「文图做法」：关闭抽屉（解除 body 滚动锁）→ 记录待恢复菜谱/滚动位置 → 跳转文图页
 * @param {number|string} recipeId 菜谱 id
 */
function handleOpenText(recipeId) {
  // 先记录当前滚动位置：文图页返回后要回到用户刚才浏览的位置
  savedListScrollTop = window.scrollY
  pendingTextRecipeId.value = recipeId
  drawerVisible.value = false
  router.push({ name: 'RecipeText', params: { id: recipeId } })
}

// 离开文图页去其他页面（而不是返回菜谱）时，取消“返回后自动打开抽屉”，避免误弹
watch(
  () => route.name,
  (name) => {
    if (name !== 'RecipeText' && name !== 'Recipes') pendingTextRecipeId.value = null
  },
)

// 从文图页返回菜谱页（keep-alive 激活）时：恢复列表状态 + 自动打开原菜谱抽屉 + 恢复滚动位置
onActivated(() => {
  // 可能刚从「我的」修改忌口，沿用当前筛选与页码重新查询。
  if (!pendingTextRecipeId.value) {
    if (listReady) fetchList()
    return
  }
  activeRecipeId.value = pendingTextRecipeId.value
  drawerVisible.value = true
  pendingTextRecipeId.value = null
  // 等 DOM 与抽屉状态恢复后再滚动，否则会被后续渲染重置到顶部
  nextTick(() => {
    window.scrollTo({ top: savedListScrollTop, behavior: 'auto' })
  })
})

// 首次进入页面：先加载菜品分类，再拉列表（keep-alive 缓存后不会重复执行）
onMounted(async () => {
  await loadDishCategories()
  listReady = true
  fetchList()
})
</script>

<template>
  <!-- 菜谱页直接展示筛选与内容，各自拥有视觉分组 -->
  <section class="recipes-page">
    <!-- 标题与真实总数：不从当前分页推算目录规模 -->
    <header class="page-heading">
      <h1 class="page-title">菜谱</h1>
      <span class="recipes__count">共 {{ total }} 道菜谱</span>
    </header>

    <!-- 搜索筛选区：通用 SearchForm（实时查询 + 关键词防抖；隐藏"查询"按钮） -->
    <SearchForm
      v-model="filters"
      :fields="filterFields"
      :show-search="false"
      @search="handleSearchNow"
      @reset="cancelSearch"
    />

    <!-- 现有食材可做开关：开启后只显示冰箱里主料齐全的菜谱 -->
    <div v-if="hasFamily" class="recipes__stock">
      <el-switch v-model="stockOnly" active-text="现有食材可做" aria-label="现有食材可做" />
      <span class="recipes__stock-hint">开启后只显示主料都能在冰箱里找到的菜谱</span>
    </div>

    <!-- 错误态：请求失败，提供重新加载 -->
    <EmptyState
      v-if="loadFailed"
      description="菜谱加载失败，请稍后重试"
      action-text="重新加载"
      @action="fetchList"
    />

    <!-- 空态：没有符合条件的数据，引导清空筛选 -->
    <EmptyState
      v-else-if="!loading && list.length === 0"
      description="没有找到符合条件的菜谱"
      action-text="清空筛选"
      @action="handleClearFilters"
    />

    <!-- 骨架屏：加载中显示与卡片同形的占位 -->
    <div v-else-if="loading" class="recipes__grid">
      <div v-for="n in 8" :key="n" class="recipes__skeleton">
        <el-skeleton animated>
          <template #template>
            <el-skeleton-item variant="image" class="recipes__skeleton-cover" />
            <div class="recipes__skeleton-body">
              <el-skeleton-item variant="h3" style="width: 60%" />
              <el-skeleton-item variant="text" style="width: 90%" />
              <el-skeleton-item variant="text" style="width: 45%" />
            </div>
          </template>
        </el-skeleton>
      </div>
    </div>

    <!-- 卡片网格：桌面 4 列，手机 2 列；点击打开详情抽屉 -->
    <div v-else class="recipes__grid">
      <RecipeCard v-for="recipe in list" :key="recipe.id" :recipe="recipe" @click="openDetail" />
    </div>

    <!-- 分页：有数据时才显示 -->
    <div v-if="!loading && list.length > 0" class="recipes__pagination">
      <el-pagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :total="total"
        :page-sizes="[12, 24, 36]"
        layout="total, sizes, prev, pager, next"
        background
        @current-change="handlePageChange"
        @size-change="handleSizeChange"
      />
    </div>

    <!-- 菜谱详情抽屉：文图做法跳独立页，返回时由 keep-alive 恢复页码与抽屉 -->
    <RecipeDetailDrawer
      v-model="drawerVisible"
      :recipe-id="activeRecipeId"
      @open-text="handleOpenText"
    />
  </section>
</template>

<style scoped lang="scss">
// 右上角计数文字
.recipes__count {
  font-size: $font-size-sm;
  color: $text-secondary;
}

// 现有食材可做开关行：开关 + 一句说明
.recipes__stock {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: $spacing-sm;
  padding: 0 0 $spacing-md;
}

// 开关说明：小字弱化
.recipes__stock-hint {
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 卡片网格：4 列等宽，窄屏自动减少列数（手机 2 列）
.recipes__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: $spacing-md;

  @media (max-width: $bp-tablet) {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  @media (max-width: $bp-mobile) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  @media (max-width: $bp-mobile) {
    gap: $spacing-sm;
  }
}

// 骨架卡片：白底 + 边框，与真实卡片尺寸接近
.recipes__skeleton {
  overflow: hidden;
  background-color: $bg-white;
  border: 1px solid $border-color-light;
  border-radius: $radius-md;
}

// 骨架封面占位高度
.recipes__skeleton-cover {
  height: 150px;
}

// 骨架文字区
.recipes__skeleton-body {
  display: flex;
  flex-direction: column;
  gap: $spacing-sm;
  padding: $spacing-md;
}

// 分页：居中，和卡片留出间距
.recipes__pagination {
  display: flex;
  justify-content: center;
  padding-top: $spacing-lg;
}
</style>
