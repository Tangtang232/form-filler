# 自动填表 / Form Filler

一个 Edge 浏览器插件：把简历等资料放进来，以后遇到招聘、注册这类网页表单，点一下就能自动填好。

An Edge extension that fills web forms (job applications, sign-ups) from your own documents using an LLM you configure.

- **一键填写**：网页右下角「自动填写」按钮，或工具栏图标里的「填写这个页面」。边生成边填，一项一项填上。
- **只用你的资料**：资料里没有的栏位留空并用橙框标出，不编造；密码、验证码、同意条款不碰；**永远不会替你点提交**。
- **会改、会写**：已有内容填错或不完整会改正；按栏位要求（字数、格式、语言）改写内容，而不是照抄。你手动填的内容不会被覆盖。
- **记住补填**：资料里没有、你手动补上的内容，可以一键存进资料库，下次自动填。
- **省钱省时**：资料很多时自动整理成精简版（只整理一次），之后每次只发送精简版；默认关闭模型的「深度思考」。
- **支持常见组件库**：Ant Design、Arco、Element Plus 的下拉、级联（省市区）、日期、日期范围，以及原生表单、iframe、Shadow DOM；需要时自动点「添加」补充多段经历。
- 中英文界面切换。

## 安装

1. 到 Releases 下载 `AI-Autofill-v*.zip`（或自己构建，见下文），完整解压。
2. 双击 `Install.bat`，按窗口提示在 `edge://extensions` 打开「开发人员模式」→「加载解压缩的扩展」→ 粘贴路径。
3. 设置页会自动打开，按三步走：连接 AI 服务 → 放入你的资料 → 开始填表。

更新：解压新版本后再双击一次 `Install.bat`，然后在扩展页点「重新加载」，并刷新已经打开的网页。

## AI 服务

需要你自己的 API。设置页填「服务地址 + API Key」，点「获取模型」选一个模型即可。

- OpenAI 兼容接口（OpenAI、DeepSeek、各类网关等）：地址如 `https://api.openai.com/v1`。
- Anthropic (Claude)：地址 `https://api.anthropic.com`，或模型名以 `claude` 开头时自动走 Claude 格式。
- 高级设置里可以改接口格式、Key 所在的请求头、额外请求头、思考强度。

## 隐私

- 资料、设置和 API Key 只保存在你本机浏览器里（IndexedDB / `chrome.storage`）。
- 填表时，页面上的栏位信息和你的资料（或精简版）会发送给**你配置的 AI 服务**，不会发往其他地方。
- 导出的备份 JSON 不含 API Key。
- 「复制诊断信息」只包含页面结构（栏位名和类型），已有内容只显示为「有值」。
- 运行记录只存耗时和 token 数，不含页面内容或个人资料。

## 开发

需要 Node.js 20+。

```bash
npm install
npm run build      # 构建到 dist/，可直接在 edge://extensions 里加载
npm run dev        # 监听构建
npm run typecheck  # 类型检查
npm run release    # 构建并打安装包 release/AI-Autofill-v*.zip
```

Windows 下也可以双击 `一键安装.bat`：自动构建、打包并安装。

| 路径 | 作用 |
|---|---|
| `src/content/scan.ts` | 识别表单：原生控件、单选/多选组、ARIA 组合框、组件库控件、「添加」按钮；推断标签、分区、提示和报错 |
| `src/content/fill.ts`、`widgets.ts` | 填写：兼容 React/Vue 的赋值和事件、选项模糊匹配、组件库下拉/级联/日期 |
| `src/content/fab.ts` | 页面悬浮按钮和结果面板（Shadow DOM 隔离） |
| `src/background/index.ts` | 调度：扫描各 frame → 调模型（流式）→ 逐项填写 → 需要时点「添加」再来一轮 |
| `src/background/llm.ts`、`stream.ts` | Claude（官方 SDK）/ OpenAI 兼容接口，流式解析 |
| `src/background/digest.ts` | 资料精简版的生成与缓存 |
| `src/background/prompt.ts` | 提示词 |
| `src/ui/` | 弹窗、设置与资料页、PDF/Word 解析 |
| `src/shared/` | 类型、IndexedDB 资料库、设置、中英文案 |

## 已知限制

- 文件上传框（简历附件）不处理。
- 扫描版（图片）PDF 读不出文字，需要把内容手动添加成条目。
- 高度自定义的网站可能识别不全；可以在弹窗里点「复制诊断信息」反馈页面结构。

## License

[MIT](LICENSE)
