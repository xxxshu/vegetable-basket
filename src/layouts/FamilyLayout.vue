<!--
  家庭端布局（S3）：顶部导航 + 内容区。
  - 顶部：logo（回首页）+ 由路由表生成的菜单 + 用户下拉（退出登录）
  - 内容：<router-view /> 渲染当前页面
-->
<script setup>
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowDown, Food, SwitchButton } from '@element-plus/icons-vue'

import AppMenu from '@/components/AppMenu.vue'
import BottomTabBar from '@/components/BottomTabBar.vue'
import { useLogout } from '@/composables/useLogout'
import { useUserStore } from '@/stores'

const router = useRouter()
const userStore = useUserStore()
// 退出登录流程统一收在 composable 里（R7：家庭端下拉 / 管理端下拉 / 移动端设置页共用）
const { logout } = useLogout()

// 需要缓存的路由页组件名：菜谱列表在跳转文图做法页后要保留筛选/页码/抽屉状态
// （组件内用 defineOptions({ name: 'RecipeListPage' }) 声明，keep-alive 按名字匹配）
const KEEP_ALIVE_PAGES = ['RecipeListPage']

// 昵称：优先昵称，兜底用户名
const nickname = computed(
  () => userStore.userInfo?.nickname || userStore.userInfo?.username || '未登录',
)
// 文字头像：取昵称第一个字（本阶段还没有真实头像）
const avatarText = computed(() => nickname.value.slice(0, 1))
// 当前角色文案：展示在用户下拉里
const roleText = computed(() => (userStore.role === 'admin' ? '管理员' : '家庭用户'))

/**
 * 同一账号在其他标签页加入家庭后，重载当前页以清除旧家庭缓存。
 * @param {StorageEvent} event 登录态持久化变更
 */
function handleStoredFamilyChange(event) {
  // 只处理当前仍有效的用户记录，跳过退出登录和已被后续写入覆盖的事件。
  if (event.storageArea !== window.localStorage || event.key !== 'user' || !event.newValue) return
  if (window.localStorage.getItem(event.key) !== event.newValue) return

  // 登录态可能被清空或包含旧格式，只有完整的同账号家庭变更需要重载。
  let savedUser
  try {
    savedUser = JSON.parse(event.newValue)?.userInfo
  } catch {
    return
  }
  const activeUser = userStore.userInfo
  if (
    activeUser &&
    savedUser?.id === activeUser.id &&
    savedUser.familyId &&
    savedUser.familyId !== activeUser.familyId
  ) {
    // 重载同时释放采购状态、路由页和菜谱 keep-alive，启动时读取已保存的身份。
    window.location.reload()
  }
}

// 仅在家庭布局存在时监听其他标签页，切换到登录页或管理端时解除监听。
onMounted(() => window.addEventListener('storage', handleStoredFamilyChange))
onBeforeUnmount(() => window.removeEventListener('storage', handleStoredFamilyChange))

/**
 * 点击 logo 回到角色首页：'/' 会按角色重定向（家庭 → 菜谱，管理 → 管理端）
 */
function goHome() {
  // 首页仍由路由守卫按角色选择，不在视觉层复制权限判断。
  router.replace('/')
}

/**
 * 下拉菜单命令分发：目前只有退出登录
 * @param {string} command el-dropdown-item 的 command 值
 */
function handleCommand(command) {
  // 复用已有退出确认与登录态清理。
  if (command === 'logout') logout()
}
</script>

<template>
  <!-- 家庭端整体容器：顶部导航 + 内容区 -->
  <el-container class="family-layout">
    <!-- 顶部导航栏 -->
    <el-header class="family-layout__header" height="64px">
      <!-- 品牌区：点击回首页 -->
      <button type="button" class="family-layout__brand" @click="goHome">
        <el-icon class="family-layout__logo"><Food /></el-icon>
        <span class="family-layout__brand-text">家庭菜篮子</span>
      </button>

      <!-- 顶部菜单：由路由表生成，当前地址自动高亮（只看家庭端路由子树） -->
      <AppMenu class="family-layout__menu" mode="horizontal" root-name="FamilyRoot" />

      <!-- 用户下拉：显示昵称与角色，可退出登录 -->
      <el-dropdown class="family-layout__user" trigger="click" @command="handleCommand">
        <button type="button" class="family-layout__user-trigger" aria-label="打开账号菜单">
          <el-avatar :size="28" class="family-layout__avatar">{{ avatarText }}</el-avatar>
          <span class="family-layout__nickname">{{ nickname }}</span>
          <el-icon><ArrowDown /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item disabled>{{ roleText }}</el-dropdown-item>
            <el-dropdown-item command="logout" divided>
              <el-icon><SwitchButton /></el-icon>
              退出登录
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </el-header>

    <!-- 内容区：路由页面渲染在这里；菜谱列表页用 keep-alive 缓存，返回时保留页码/筛选/抽屉 -->
    <el-main class="family-layout__main">
      <router-view v-slot="{ Component }">
        <keep-alive :include="KEEP_ALIVE_PAGES">
          <component :is="Component" />
        </keep-alive>
      </router-view>
    </el-main>

    <!-- 移动端底部导航：桌面/平板隐藏（R2） -->
    <BottomTabBar />
  </el-container>
</template>

<style scoped lang="scss">
// 整体布局：纵向排布，撑满视口
.family-layout {
  min-height: 100vh;
}

// 顶部导航：和正文共享左右边缘，滚动时保持导航可达
.family-layout__header {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: $spacing-lg;
  padding: 0 max(#{$spacing-xl}, calc((100% - #{$content-max-width}) / 2));
  background-color: $bg-white;
  border-bottom: 1px solid $border-color-light;
}

// 品牌区：图标 + 名称，可点击回首页
.family-layout__brand {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  flex-shrink: 0;
  padding: 0;
  min-height: 44px;
  color: $color-primary;
  background: transparent;
  border: 0;
  cursor: pointer;
  user-select: none;
}

// 品牌图标：主色
.family-layout__logo {
  font-size: 26px;
  color: $color-primary;
}

// 品牌名称：加粗，作为页面左上角标识
.family-layout__brand-text {
  font-size: $font-size-md;
  font-weight: 700;
  color: $color-primary-dark;
  white-space: nowrap;
}

// 菜单：占据剩余空间
.family-layout__menu {
  flex: 1;
  min-width: 0;
}

// 用户下拉触发器：头像 + 昵称 + 箭头
.family-layout__user-trigger {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  min-height: 44px;
  padding: 0 $spacing-xs;
  color: $text-regular;
  background: transparent;
  border: 0;
  cursor: pointer;
}

// 文字头像：主色浅底 + 主色文字
.family-layout__avatar {
  color: $color-primary-dark;
  background-color: rgba($color-primary, 0.15);
}

// 昵称：限制宽度避免把菜单挤走
.family-layout__nickname {
  max-width: 120px;
  overflow: hidden;
  font-size: $font-size-base;
  color: $text-regular;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// 页面直接铺在暖底上；宽屏限宽，避免表单和卡片无限拉伸
.family-layout__main {
  width: 100%;
  max-width: calc(#{$content-max-width} + #{$spacing-xl * 2});
  margin: 0 auto;
  padding: $spacing-xl;
  overflow: visible;
  background-color: $bg-page;
}

// 平板导航收紧间距，原有全部菜单仍能容纳。
@media (min-width: #{$bp-mobile + 1px}) and (max-width: $bp-tablet) {
  .family-layout__header {
    gap: $spacing-md;
    padding: 0 $spacing-xl;
  }

  // 中屏优先显示菜单，账号仍可通过头像访问。
  .family-layout__nickname {
    display: none;
  }

  // 菜单减少横向内边距，不改变导航项。
  :deep(.el-menu-item) {
    padding: 0 10px;
  }

  // 平板保留全部入口的文字，给最后一个菜单项与账号按钮留出独立的点击区。
  :deep(.el-menu--horizontal .el-menu-item .el-icon) {
    display: none;
  }
}

// 手机断点（≤768px）：隐藏顶部菜单，收窄页头，内容区为底部 Tab 预留空间
@media (max-width: $bp-mobile) {
  .family-layout__header {
    gap: $spacing-sm;
    padding: 0 $spacing-md;
  }

  // 顶部菜单由底部 Tab 替代
  .family-layout__menu {
    display: none;
  }

  // 品牌文字缩小，给头像留空间
  .family-layout__brand-text {
    font-size: $font-size-md;
  }

  // 手机菜单隐藏后，把账号入口推到最右。
  .family-layout__user {
    margin-left: auto;
  }

  // 昵称在手机上隐藏（只留头像），点击头像仍可退出登录
  .family-layout__nickname {
    display: none;
  }

  // 内容区：左右收窄到 16px，底部预留「底部 Tab 高度 + iOS 安全区」
  .family-layout__main {
    padding: $spacing-md;
    padding-bottom: calc(#{$bottom-tab-height} + #{$spacing-md} + env(safe-area-inset-bottom));
  }
}

// 顶部菜单样式微调：去掉默认底边线，选中项用主色下划线
:deep(.el-menu--horizontal) {
  --el-menu-horizontal-height: 40px;
  border-bottom: none;
  background-color: transparent;
}

// 桌面导航使用浅绿选中底，和底部 Tab 的状态保持同一语言
:deep(.el-menu--horizontal .el-menu-item) {
  margin: 0 2px;
  border-bottom: none;
  border-radius: $radius-sm;
}

// 激活态同时有底色和字重，避免只靠色相辨认。
:deep(.el-menu--horizontal .el-menu-item.is-active) {
  color: $color-primary;
  font-weight: 600;
  background-color: rgba($color-primary, 0.08);
  border-bottom: none;
}
</style>
