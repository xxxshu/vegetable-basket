// ECharts 按需引入（S8；R7 移除营养雷达后只剩 3 种图）
// 为什么按需：`import * as echarts from 'echarts'` 会把全部图表类型与组件打进 bundle（体积大、首屏慢）；
// 周计划只用环形和条形图，从 `echarts/core` 注册两类图及必要组件。
// 约定：页面与组件统一 `import { echarts } from '@/utils/echarts'`，不要在业务代码里直接 import 'echarts'。
import * as echarts from 'echarts/core'
import { BarChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

// ChartCard 用 HTML 渲染标题和精确值，画布只负责绘图与提示。
echarts.use([PieChart, BarChart, GridComponent, TooltipComponent, CanvasRenderer])

export { echarts }
