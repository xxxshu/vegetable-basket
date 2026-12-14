<!--
  登录与注册共用一张表单卡。注册时确认密码并由服务端创建家庭，
  两种操作成功后都写入 Pinia，并保留 ?redirect= 回跳。
-->
<script setup>
// reactive 管整个表单对象；ref 管单个值/实例；computed 管派生文案；nextTick 等 Vue 把本轮改动刷到界面。
import { computed, nextTick, reactive, ref } from 'vue'
// useRoute() 读当前地址；useRouter() 拿能执行跳转的路由器。两个名字相似，但一个读，一个操作。
import { useRoute, useRouter } from 'vue-router'
// 这三个是模板里的图标组件，不参与认证。
import { Food, Lock, User } from '@element-plus/icons-vue'

// @ 指向 src；这里经 stores/index.js 找到当前应用共用的登录态仓库。
import { useUserStore } from '@/stores'
// 没有可用的回跳地址时，把角色转换成默认首页路径。
import { getHomePathByRole } from '@/utils/permission'

// 拿到 router 对象，后面调用 router.replace() 导航。
const router = useRouter()
// 读本次导航的 path/query 等；route.query.redirect 就是地址栏里的回跳参数。
const route = useRoute()
// 这里拿的是仓库实例，不是发接口；组件里直接用 userStore.role，不必再写 .value。
const userStore = useUserStore()

// 注册时才使用确认密码，登录请求仍只提交用户名和密码
// 三个输入共用同一个对象；模板 v-model 往对应属性写，所以在 JS 里是 form.username，不必写 form.value.username。
const form = reactive({ username: '', password: '', confirmPassword: '' })
// el-form 实例：提交前调用 validate() 做整体校验
// 这不是表单数据：模板的 ref="formRef" 会在挂载后放入 el-form 组件实例，供 JS 调用它的方法。
const formRef = ref(null)
// 切换入口后回到首个字段，键盘用户可以直接继续填写
// 和模板中 ref="usernameInput" 对应；它装的是 el-input 的组件实例，不是用户名字符串。
const usernameInput = ref(null)
// 保留在同一路由内切换，继续使用守卫记录的回跳地址
// true 表示注册；初始 false 所以先显示登录。
const isRegistering = ref(false)
// 标题和主要操作描述同一件事
// ? : 是二选一；computed 会随 isRegistering 变化，不需要切换时再单独给标题或按钮赋值。
const actionLabel = computed(() => (isRegistering.value ? '注册' : '登录'))
// 提交中状态：防止用户双击重复请求
// 这是前端提交锁。还没开始校验/发请求时是 false，开始后在 finally 中统一解除。
const loading = ref(false)

// 用户名和密码沿用登录规则，注册的确认项仅在渲染为表单字段时参与校验
const rules = {
  // 和 el-form-item 的 prop="username" 同名，Element Plus 才知道这个字段应用这组规则。
  username: [
    // required 是必填；blur 指输入框失去焦点时也会校验；主动调用 validate() 仍会校验。
    { required: true, message: '请输入用户名', trigger: 'blur' },
    // 长度不在 5–12 时显示这条信息；校验消息不由 axios 显示。
    { min: 5, max: 12, message: '用户名长度为 5-12 位', trigger: 'blur' },
  ],
  // 对应 prop="password"；登录和注册共用这一组。
  password: [
    // 没有填密码时，提示停留在该表单项。
    { required: true, message: '请输入密码', trigger: 'blur' },
    // 这里检查长度，不会帮用户裁掉密码两端空格。
    { min: 6, max: 18, message: '密码长度为 6-18 位', trigger: 'blur' },
  ],
  // 只有注册模式渲染此表单项时，它才参与 el-form 的整表校验。
  confirmPassword: [
    // 先声明必填，不能因为两次都是空值就认为确认密码通过。
    { required: true, message: '请再次输入密码', trigger: 'blur' },
    // 传入的是函数本身，不加括号；Element Plus 校验时会把规则和当前字段值传进去。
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
  // === 严格比较；相等时 || 左边为 true，直接返回 true；不等时才构造 Error 交给表单显示，这里没有 throw。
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
  // query 是 ? 后的参数对象；直接进入 /login 时可能没有 redirect。
  const redirect = route.query.redirect
  // 把三项检查合成一个布尔值；只有下面三个条件都成立才允许回跳到该路径。
  const isValidRedirect =
    // && 遇到假值立即停止：先排除 undefined、null、数组，再调用 startsWith；/ 开头但不能是 //。
    typeof redirect === 'string' && redirect.startsWith('/') && !redirect.startsWith('//')
  // 通过就返回原地址（可含 query 和 hash），否则按 role 选首页；这一步只选字符串，不执行跳转。
  return isValidRedirect ? redirect : getHomePathByRole(role)
}

/**
 * 一键填入演示账号：只改表单值，不自动提交。
 * @param {{ username: string, password: string }} account 演示账号
 */
function fillAccount(account) {
  // 演示账号填入两项输入，清除上一次手动填写留下的校验提示
  // 取当前点击的演示账号的用户名；v-model 会把变化显示在输入框内。
  form.username = account.username
  // 只填密码值，没有调用 handleSubmit，不会自动发请求。
  form.password = account.password
  // 清掉旧字段报错，而且不改刚填到 form 里的值。
  formRef.value.clearValidate()
}

/**
 * 切换登录与注册入口，保留用户名。
 * 副作用：清理密码、表单校验提示，并把焦点移到用户名。
 */
async function switchMode() {
  // 密码输入的用途在两种模式间不同，清空后避免把登录密码带进注册
  // Element Plus 的 el-form 方法；不传字段名就清除所有当前表单项的校验状态（红边/错误文字），不清空输入，也不重新校验。
  formRef.value.clearValidate() // 清除上一个模式的校验结果
  // 清除输入值是这一行赋值完成的，不是 clearValidate() 做的；v-model 负责更新密码框。
  form.password = '' // 清除密码输入框的值
  // 即使确认密码框当前未渲染，属性仍在 form 对象里，需要单独归零，避免下次显示旧值。
  form.confirmPassword = '' // 清除确认密码输入框的值
  // ! 把布尔值反过来；Vue 随后更新标题、确认密码项和密码框的 autocomplete。
  isRegistering.value = !isRegistering.value // 取反切换登录/注册状态

  // 等待输入框切换自动填充属性后再聚焦
  // 只等 Vue 本轮响应式更新渲染完；不是等固定毫秒数，不发请求，也不需要手动找 DOM。
  await nextTick() // 等待 DOM 更新完成
  // 调用 el-input 实例公开的 focus()，让键盘输入回到用户名；它不改变用户名内容。
  usernameInput.value.focus() // 聚焦用户名输入框
}

/**
 * 校验并提交当前表单，成功后按角色或原访问地址跳转。
 * 副作用：写入登录态、提示操作结果、导航到业务页面。
 */
async function handleSubmit() {
  // 按钮和回车走同一条路径，校验期间也拦住重复提交
  // 前一次提交还在进行就结束这次函数，避免连续点击/回车导致重复请求。
  if (loading.value) return
  // 校验也是异步的，所以这里先锁，而不是等到发请求时才锁。
  loading.value = true

  // 把校验、发请求、跳转放到同一个 try，确保所有出口都经过下面的 finally。
  try {
    // 字段错误由表单就地展示，校验通过后才向后端发请求
    // validate 是 el-form 对所有已挂载字段执行规则的方法，返回 Promise；成功得到 true，校验拒绝则用这里的 catch 变成 false。
    const valid = await formRef.value.validate().catch(() => false)
    // 字段已自行展示错误；此处提前结束，不请求接口，但仍会经过 finally。
    if (!valid) return

    // 确认密码只发送给注册接口，两个入口由同一 store 保存登录态
    // 从响应式表单取当前两个字段，组成实际要交给 store 的普通对象；不直接把整个 form 发出去。
    const credentials = { username: form.username, password: form.password }
    // 这里读的是本次表单模式，不是用户角色；true 才走注册。
    if (isRegistering.value) {
      // ...credentials 展开两个字段，再补上确认密码；await 等 store 请求且保存会话完成，失败就跳到 catch。
      await userStore.register({ ...credentials, confirmPassword: form.confirmPassword })
      // 上一行没有抛错才到这里，展示全局成功提示。
      ElMessage.success('注册成功，家庭已创建')
    } else {
      // 登录只发送用户名和密码；同样等 store 保存会话后才继续。
      await userStore.login(credentials)
      // 从刚保存的 userInfo 取昵称插进提示字符串。
      ElMessage.success(`欢迎回来，${userStore.userInfo.nickname}`)
    }

    // 动态路由由全局守卫在导航时按返回的平台角色注册
    // 先算目标地址，再用 Vue Router 替换当前历史条目；导航仍会经过全局守卫。
    await router.replace(getRedirectPath(userStore.role))
  } catch {
    // 认证请求拒绝后跳到这里，不再显示成功或导航；这里不重复弹请求层已处理的错误。
    // 认证接口的错误提示由 request.js 的响应拦截器统一展示
  } finally {
    // 不论成功、异常还是 try 内提前 return，这一段都会执行。
    // 请求或校验失败后，保留输入，允许修正并重试
    // 释放提交锁，让留在页面的用户可以改输入再试。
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
        <p class="login__brand-desc">从菜谱安排一周，再按计划准备采购清单。</p>
        <ul class="login__brand-list">
          <li>按周排餐，自动汇总要买的食材</li>
          <li>在计划里查看本周食材和做法</li>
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
        <!-- 下方 ref 连到 formRef，model 是字段值，rules 是规则；冒号传 JS 值，@submit.prevent 阻止原生页面提交后调用 handleSubmit。 -->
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
          <!-- prop="username" 把这一项关联到 model.username 和 rules.username；里面的 v-model.trim 负责同步值并去掉用户名两端空格。 -->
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
          <!-- v-if 为 false 时这项不挂载；model 里有这个属性不意味着登录也要校验它。 -->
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
            <!-- type="primary" 只管 Element Plus 外观；native-type="submit" 才生成原生提交按钮，点击和提交回车都会走表单的 submit。 -->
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
