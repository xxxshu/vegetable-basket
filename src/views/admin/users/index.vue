<script setup>
import { computed, ref } from 'vue'

import { deleteAdminUser, getAdminUserPage } from '@/api/adminUsers'
import ProTable from '@/components/ProTable.vue'
import SearchForm from '@/components/SearchForm.vue'

// 筛选表单保留输入草稿，管理员确认关键词时再请求第一页。
const searchForm = ref({ keyword: '' })
const filters = ref({ keyword: '' })
const filterFields = [
  { type: 'input', prop: 'keyword', label: '关键词', placeholder: '输入用户名或昵称' },
]

// 账号与家庭归属放在同一列，窄屏也能在删除前看见用户身份。
const columns = [
  { label: '用户信息', slot: 'account', minWidth: 120 },
  { label: '操作', slot: 'actions', width: 72 },
]

// 删除完成后沿用当前搜索条件与页码重新加载，表格分页根据总数调整页码。
const tableRef = ref(null)
const deletingId = ref(null)

/** 根据已提交的关键词提示空列表，页面不需要另行请求判断。 */
const emptyText = computed(() => (filters.value.keyword ? '没有找到匹配的用户' : '暂无普通用户'))

/** 提交关键词。无参数与返回值，副作用是让表格使用新条件查询。 */
function applySearch() {
  // 按回车与点击查询使用相同的搜索条件。
  filters.value = { keyword: searchForm.value.keyword.trim() }
}

/** 重置关键词。无参数与返回值，副作用是重新查询全部普通用户。 */
function resetSearch() {
  // SearchForm 自己会清空输入框，这里同步清空表格实际使用的条件。
  filters.value = { keyword: '' }
}

/**
 * 保留数据库中的注册日期，避免按浏览器时区重新解析。
 * @param {string} createdAt 用户注册时间
 * @returns {string} YYYY-MM-DD 日期字符串，无副作用
 */
function registrationDate(createdAt) {
  return createdAt.slice(0, 10)
}

/**
 * 请求管理员确认后删除用户。
 * @param {{ id: number, username: string }} row 当前选中的普通用户
 * @returns {Promise<void>} 操作结束时完成
 * 副作用：删除账号，更新表格，并提示管理员操作结果。
 */
async function handleDelete(row) {
  // 保留确认机会，并在执行前说明删除对家庭的影响。
  const confirmed = await ElMessageBox.confirm(
    `删除「${row.username}」后无法恢复。若家庭还有其他成员，系统会保留家庭数据，并在需要时安排新户主。家庭没有成员时会清理家庭数据。`,
    '删除用户',
    {
      type: 'warning',
      confirmButtonType: 'danger',
      confirmButtonText: '删除用户',
      cancelButtonText: '取消',
      autofocus: false,
    },
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed || deletingId.value !== null) return

  // 同一时刻只提交一次删除，避免多次刷新让列表跳动。
  deletingId.value = row.id
  try {
    // 等待后端完成家庭处理后再刷新，继任人的身份可随列表更新。
    await deleteAdminUser(row.id)
    ElMessage.success('用户已删除')
    await tableRef.value?.reload()
  } catch {
    // 接口失败由统一请求层展示具体错误。
  } finally {
    // 删除失败时也恢复按钮，允许管理员纠正问题后重试。
    deletingId.value = null
  }
}
</script>

<template>
  <section>
    <!-- 复用管理端页头，标题说明当前只管理用户。 -->
    <header class="page-heading">
      <h1 class="page-title">用户管理</h1>
    </header>

    <!-- 搜索输入与确认沿用后台其他列表的表单样式。 -->
    <SearchForm
      v-model="searchForm"
      :fields="filterFields"
      @search="applySearch"
      @reset="resetSearch"
    />

    <!-- 表格沿用公共分页、加载和空态，管理员只操作普通用户。 -->
    <ProTable
      ref="tableRef"
      :columns="columns"
      :api="getAdminUserPage"
      :params="filters"
      :empty-text="emptyText"
    >
      <!-- 用户名用于核对目标，昵称补充显示名，防止两个相同昵称的用户被混淆。 -->
      <template #account="{ row }">
        <!-- Element Plus 预渲染列插槽时可能暂时没有行对象。 -->
        <div v-if="row" class="user-account">
          <!-- 账号主体优先显示，长用户名或昵称可以在窄屏断行。 -->
          <div>
            <p class="user-account__name">{{ row.username }}</p>
            <!-- 昵称与用户名相同时只显示一次。 -->
            <p v-if="row.nickname && row.nickname !== row.username" class="user-account__meta">
              {{ row.nickname }}
            </p>
          </div>

          <!-- 家庭编号和身份用于判断删除操作会影响哪个家庭。 -->
          <p v-if="row.familyId != null" class="user-account__meta">
            家庭 {{ row.familyId }} · {{ row.isFamilyOwner ? '户主' : '成员' }}
          </p>

          <!-- 保留注册日期，避免宽屏才看得到用户的注册信息。 -->
          <p v-if="row.createdAt" class="user-account__meta">
            注册于
            <time :datetime="registrationDate(row.createdAt)">{{
              registrationDate(row.createdAt)
            }}</time>
          </p>
        </div>
      </template>

      <!-- 删除入口保留在每行，确认窗内再次显示用户名。 -->
      <template #actions="{ row }">
        <el-button
          v-if="row"
          class="user-delete"
          link
          type="danger"
          :aria-label="`删除用户 ${row.username}`"
          :loading="deletingId === row.id"
          :disabled="deletingId !== null"
          @click="handleDelete(row)"
        >
          删除
        </el-button>
      </template>
    </ProTable>
  </section>
</template>

<style scoped lang="scss">
// 宽屏将家庭和日期与账号并排，方便逐行比较。
.user-account {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: $spacing-md;
  overflow-wrap: anywhere;
}

// 优先突出实际登录用户名，避免与昵称混淆。
.user-account__name {
  color: $text-primary;
  font-weight: 600;
}

// 昵称、家庭归属与注册时间沿用表格辅助信息色。
.user-account__meta {
  color: $text-secondary;
  font-size: $font-size-sm;
}

// 侧栏压缩正文时把账号元数据改为纵排，删除入口保持可触达。
@media (max-width: $bp-tablet) {
  // 内容区被侧栏收窄时纵向排列信息，保留右侧操作入口。
  .user-account {
    grid-template-columns: minmax(0, 1fr);
    gap: $spacing-xs;
  }

  // 删除保留足够的触摸高度，按钮仍使用后台共用的链接样式。
  .user-delete {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
