// ECharts 按需引入：周计划用环形和条形图，菜谱详情用热量仪表盘。
// 为什么按需：`import * as echarts from 'echarts'` 会把全部图表类型与组件打进 bundle（体积大、首屏慢）；
// 约定：页面与组件统一 `import { echarts } from '@/utils/echarts'`，不要在业务代码里直接 import 'echarts'。
import * as echarts from 'echarts/core'
import { BarChart, GaugeChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

// ChartCard 用 HTML 渲染标题和精确值，画布只负责绘图与提示。
echarts.use([PieChart, BarChart, GaugeChart, GridComponent, TooltipComponent, CanvasRenderer])

export { echarts }
