<!--
  登录与注册共用一张表单卡。注册时确认密码并由服务端创建家庭，
  两种操作成功后都写入 Pinia，并保留 ?redirect= 回跳。
-->
<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Food, Lock, User } from '@element-plus/icons-vue'

import { useUserStore } from '@/stores'
import { getHomePathByRole } from '@/utils/permission'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

// 注册时才使用确认密码，登录请求仍只提交用户名和密码
const form = reactive({ username: '', password: '', confirmPassword: '' })
// el-form 实例：提交前调用 validate() 做整体校验
const formRef = ref(null)
// 切换入口后回到首个字段，键盘用户可以直接继续填写
const usernameInput = ref(null)
// 保留在同一路由内切换，继续使用守卫记录的回跳地址
const isRegistering = ref(false)
// 标题和主要操作描述同一件事
const actionLabel = computed(() => (isRegistering.value ? '注册' : '登录'))
// 提交中状态：防止用户双击重复请求
const loading = ref(false)

// 用户名和密码沿用登录规则，注册的确认项仅在渲染为表单字段时参与校验
const rules = {
  username: [
    { required: true, message: '请输入用户名', trigger: 'blur' },
    { min: 5, max: 12, message: '用户名长度为 5-12 位', trigger: 'blur' },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, max: 18, message: '密码长度为 6-18 位', trigger: 'blur' },
  ],
  confirmPassword: [
    { required: true, message: '请再次输入密码', trigger: 'blur' },
    { validator: validateConfirmation, trigger: 'blur' },
  ],
}

// 演示账号：方便答辩/验收时快速登录（真实项目不会把账号写死在前端）
const demoAccounts = [
  { role: '家庭用户', username: 'family', password: '123456' },
  { role: '管理员', username: 'admin', password: '123456' },
]

/**
 * 判断注册时两次输入的密码是否一致。
 * @param {object} _rule 当前 Element Plus 校验规则
 * @param {string} value 确认密码字段的输入
 * @returns {boolean | Error} 校验结果，由表单显示错误
 */
function validateConfirmation(_rule, value) {
  // 逐字比较，保持和后端一致，不裁剪用户密码的空格
  return value === form.password || new Error('两次输入的密码不一致')
}

/**
 * 取登录成功后的跳转地址。
 * 优先回跳 ?redirect=（守卫在未登录时记录的原始地址）；
 * 只接受站内路径（以 / 开头且不是 //），防止 redirect 被利用跳到外部网站。
 * @param {string} role 当前登录角色
 * @returns {string} 跳转地址
 */
function getRedirectPath(role) {
  // 登录或注册共用进入此页时保留的回跳信息
  const redirect = route.query.redirect
  const isValidRedirect =
    typeof redirect === 'string' && redirect.startsWith('/') && !redirect.startsWith('//')
  return isValidRedirect ? redirect : getHomePathByRole(role)
}

/**
 * 一键填入演示账号：只改表单值，不自动提交。
 * @param {{ username: string, password: string }} account 演示账号
 */
function fillAccount(account) {
  // 演示账号填入两项输入，清除上一次手动填写留下的校验提示
  form.username = account.username
  form.password = account.password
  formRef.value.clearValidate()
}

/**
 * 切换登录与注册入口，保留用户名。
 * 副作用：清理密码、表单校验提示，并把焦点移到用户名。
 */
async function switchMode() {
  // 密码输入的用途在两种模式间不同，清空后避免把登录密码带进注册
  formRef.value.clearValidate()
  form.password = ''
  form.confirmPassword = ''
  isRegistering.value = !isRegistering.value

  // 等待输入框切换自动填充属性后再聚焦
  await nextTick()
  usernameInput.value.focus()
}

/**
 * 校验并提交当前表单，成功后按角色或原访问地址跳转。
 * 副作用：写入登录态、提示操作结果、导航到业务页面。
 */
async function handleSubmit() {
  // 按钮和回车走同一条路径，校验期间也拦住重复提交
  if (loading.value) return
  loading.value = true

  try {
    // 字段错误由表单就地展示，校验通过后才向后端发请求
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid) return

    // 确认密码只发送给注册接口，两个入口由同一 store 保存登录态
    const credentials = { username: form.username, password: form.password }
    if (isRegistering.value) {
      await userStore.register({ ...credentials, confirmPassword: form.confirmPassword })
      ElMessage.success('注册成功，家庭已创建')
    } else {
      await userStore.login(credentials)
      ElMessage.success(`欢迎回来，${userStore.userInfo.nickname}`)
    }

    // 动态路由由全局守卫在导航时按返回的平台角色注册
    await router.replace(getRedirectPath(userStore.role))
  } catch {
    // 认证接口的错误提示由 request.js 的响应拦截器统一展示
  } finally {
    // 请求或校验失败后，保留输入，允许修正并重试
    loading.value = false
  }
}
</script>

<template>
  <!-- 整页两栏容器：左侧品牌区 + 右侧登录卡 -->
  <div class="login">
    <!-- 左侧品牌区：桌面端展示项目定位，窄屏由样式隐藏 -->
    <aside class="login__brand">
      <div class="login__brand-inner">
        <h1 class="login__brand-title">这周吃什么，<br />交给计划来安排</h1>
        <p class="login__brand-desc">
          菜谱 → 一周计划 → 采购清单 → 预算与营养报表，一条链路全部打通。
        </p>
        <ul class="login__brand-list">
          <li>按周排餐，自动汇总要买的食材</li>
          <li>预算、热量、营养一目了然</li>
          <li>采购清单按计划自动生成，少买不浪费</li>
        </ul>
      </div>
    </aside>

    <!-- 右侧登录卡：420px 宽度，垂直居中 -->
    <section class="login__panel">
      <div class="login__card">
        <!-- 品牌在手机登录时也可见，避免隐藏桌面侧栏后失去产品标识 -->
        <div class="login__identity">
          <el-icon><Food /></el-icon>
          <span>家庭菜篮子</span>
        </div>
        <!-- 注册前说明创建家庭的结果，登录继续提示后台共用入口 -->
        <h2 class="login__title">{{ actionLabel }}</h2>
        <p class="login__subtitle">
          {{
            isRegistering
              ? '注册后会为你创建一个家庭。'
              : '家庭用户与管理端共用一个入口，登录后自动进入对应端'
          }}
        </p>

        <!-- 两种模式共用字段与主按钮，原生提交同时支持点击和回车 -->
        <el-form
          ref="formRef"
          :model="form"
          :rules="rules"
          label-position="top"
          size="large"
          :disabled="loading"
          @submit.prevent="handleSubmit"
        >
          <!-- 用户名用于登录和注册，提交前裁剪两端空格 -->
          <el-form-item label="用户名" prop="username">
            <el-input
              ref="usernameInput"
              v-model.trim="form.username"
              name="username"
              :prefix-icon="User"
              placeholder="请输入用户名（5-12 位）"
              clearable
              autocomplete="username"
            />
          </el-form-item>

          <!-- 注册时提示密码管理器创建新密码，登录时继续使用已保存密码 -->
          <el-form-item label="密码" prop="password">
            <el-input
              v-model="form.password"
              name="password"
              :prefix-icon="Lock"
              type="password"
              placeholder="请输入密码（6-18 位）"
              show-password
              clearable
              :autocomplete="isRegistering ? 'new-password' : 'current-password'"
            />
          </el-form-item>

          <!-- 确认密码仅在注册时展示并参与校验 -->
          <el-form-item v-if="isRegistering" label="确认密码" prop="confirmPassword">
            <el-input
              v-model="form.confirmPassword"
              name="confirmPassword"
              :prefix-icon="Lock"
              type="password"
              placeholder="请再次输入密码"
              show-password
              clearable
              autocomplete="new-password"
            />
          </el-form-item>

          <!-- 提交按钮：loading 期间不可重复点击 -->
          <el-form-item>
            <el-button type="primary" native-type="submit" class="login__submit" :loading="loading">
              {{ actionLabel }}
            </el-button>
          </el-form-item>
        </el-form>

        <!-- 次操作保持就近可达，切换方式不增加新的回跳路径 -->
        <el-button class="login__switch" :disabled="loading" @click="switchMode">
          {{ isRegistering ? '返回登录' : '注册新账号' }}
        </el-button>

        <!-- 演示账号仅用于登录，点击填入后仍由用户主动提交 -->
        <div v-if="!isRegistering" class="login__accounts">
          <p class="login__accounts-label">演示账号（点击填入）</p>
          <el-button
            v-for="account in demoAccounts"
            :key="account.username"
            plain
            size="small"
            :disabled="loading"
            @click="fillAccount(account)"
          >
            {{ account.role }}：{{ account.username }} / {{ account.password }}
          </el-button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
// 整页容器：左右两栏、占满视口；页面底色取全局变量
.login {
  display: flex;
  min-height: 100vh;
  background-color: $bg-page;
}

// 桌面品牌区用单一深绿，不以渐变或插画抢占表单的任务重心
.login__brand {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: $spacing-xxl;
  color: $bg-white;
  background-color: $color-primary-dark;
}

// 品牌内容限宽：大屏下文字不会被拉得过长
.login__brand-inner {
  max-width: 420px;
}

// 品牌主标题：页面最大字号，撑住视觉重心
.login__brand-title {
  font-size: 40px;
  line-height: 1.35;
  color: $bg-white;
}

// 品牌副标题：说明产品核心链路
.login__brand-desc {
  margin-top: $spacing-md;
  font-size: $font-size-md;
  line-height: 1.8;
  color: rgba($bg-white, 0.86);
}

// 品牌能力点列表：每条前面加一个小圆点
.login__brand-list {
  margin-top: $spacing-xl;

  li {
    position: relative;
    padding-left: $spacing-md;
    margin-bottom: $spacing-sm;
    font-size: $font-size-base;
    color: rgba($bg-white, 0.92);

    &::before {
      position: absolute;
      top: 9px;
      left: 0;
      width: 6px;
      height: 6px;
      content: '';
      background-color: rgba($bg-white, 0.7);
      border-radius: 50%;
    }
  }
}

// 右侧登录区：宽度占一半，内容居中
.login__panel {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 50%;
  padding: $spacing-xl;
}

// 登录表单为单一白色工作区，浅描边和暖底分隔，不叠加阴影
.login__card {
  width: 420px;
  max-width: 100%;
  padding: $spacing-xl;
  background-color: $bg-white;
  border-radius: $radius-lg;
  border: 1px solid $border-color-light;
}

// 产品标识独立于登录标题，桌面与手机共用同一品牌图标。
.login__identity {
  display: flex;
  align-items: center;
  gap: $spacing-sm;
  margin-bottom: $spacing-xl;
  font-size: $font-size-md;
  font-weight: 600;
  color: $color-primary;
}

// 品牌图标来自已有图标库，不新增图形资产。
.login__identity .el-icon {
  font-size: 26px;
}

// 登录标题
.login__title {
  font-size: $font-size-xl;
  color: $text-primary;
}

// 登录副标题：弱化文字，说明登录入口规则
.login__subtitle {
  margin-top: $spacing-xs;
  margin-bottom: $spacing-lg;
  font-size: $font-size-sm;
  color: $text-secondary;
}

// 两种操作都保留足够的点击区域，主操作用主题色区分
.login__submit,
.login__switch {
  width: 100%;
  min-height: 44px;
}

// 演示账号区域：与表单拉开距离
.login__accounts {
  display: flex;
  flex-wrap: wrap;
  gap: $spacing-sm;
  padding-top: $spacing-md;
  margin-top: $spacing-md;
  border-top: 1px dashed $border-color-light;
}

// 演示账号说明文字：占满一行
.login__accounts-label {
  width: 100%;
  font-size: $font-size-xs;
  color: $text-secondary;
}

// 演示按钮在手机也易于点中，gap 取代相邻按钮的额外 margin。
.login__accounts :deep(.el-button) {
  min-height: 36px;
  margin-left: 0;
}

// 窄屏适配：隐藏左侧品牌区，登录卡独占一屏
@media (max-width: $bp-tablet) {
  .login__brand {
    display: none;
  }

  .login__panel {
    width: 100%;
  }
}

// 小屏表单收窄边缘，320px 宽度也能容纳完整账号和错误提示。
@media (max-width: $bp-mobile) {
  .login__panel {
    padding: $spacing-md;
  }

  // 字段优先占宽，不保留桌面 32px 内边距。
  .login__card {
    padding: $spacing-lg;
  }

  // 演示账号保持一行一个，避免按钮文字被挤出卡片。
  .login__accounts :deep(.el-button) {
    width: 100%;
    min-height: 44px;
  }
}
</style>
