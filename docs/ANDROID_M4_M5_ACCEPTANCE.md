# Android M4–M5 候选版验证

2026-12-10 在 `codex/android-m4a` 工作树验证，基线为 `995e31b`。移动候选包为 `mathsemble-mobile-0.1.0-685c7199ded0.zip`，SHA-256 为 `685c7199ded097a3e2cbcffff7887e8844477220dd097c9a8393e986ac6cd996`。

## 本轮结果

| 范围 | 结果 |
| --- | --- |
| 桌面构建与回归 | `npm run check` 通过，1,179 项通过，零失败、零跳过。桌面主包 SHA-256 为 `b8ad7f4563598e7f47a273e1b34cb31874c677d16127811921c38427e3a0dcdf` |
| 移动安装包 | `npm --prefix mobile test` 通过，23 项通过，零失败、零跳过。核对安装三件套，在 Windows Chromium 158 运行实际构建的入口，Obsidian 接口由测试宿主模拟 |
| Android 侧流程 | 检查了 v1–v4 方案、10,001 项素材摘要、触控配额、锁题和换题、分值和稳定片段、账本、文件选择器导入、媒体归档，以及 A4 单栏、双栏和试听。师生两版均走实际 HTML 和 PDF 保存入口，另查了取消与来源失效 |
| 旧版数据互读 | Chrome 中读取旧桌面材料包与账本，移动写出的文件可由旧版桌面校验器读取。核对中文、BOM、CRLF、二进制附件和摘要。再禁用原生 Base64 API 验证兼容回退 |
| M5 浏览器样张 | 使用 MathJax 4 CHTML，生成学生版及教师版各两页。Poppler 确认 210 × 297 mm A4，每页为 180 DPI 的 1488 × 2105 图像。逐页核对中文、公式和示例图片，教师答案标记仅出现在教师版。损坏图片会阻止输出，第一页完成后取消会清理离屏渲染 |
| Windows Obsidian | 1.15.1 的新建隔离库重开上次平板同步的《随机事件与概率的意义》，学生版 2 页、教师版 3 页。与上次同一方案的 Windows 基准共 5 页逐页抽取文本及 100 DPI 像素一致 |

本轮修复了编排页残留按钮引用、独立 HTML 遗漏 MathJax 字形字体映射、归档遗漏已捕获媒体三处问题。相关回归入口为 [移动安装包](../mobile/test/installed.test.mjs) 和 [MathJax PDF](../mobile/test/pdf-output.test.mjs)。本机证据包括工作树根目录的 `android-m5-desktop-final.log`、`android-installed-final.log`，以及 `.local/m5-proof/` 的浏览器师生样张和 `.local/m5-windows/windows-pdf-comparison.json`。

## 真机边界

2026-12-10 本地验证期间 ADB 未列出设备。Android 12 手机的后续联机结果见本文末尾。Android 16 平板、真实 TikZ 插件、系统打印、峰值内存及实体出纸仍待核对。当前移动包为本机候选，教学库试用和公开发布沿用原计划的验收条件。[Android 实施规划](ANDROID_COMPATIBILITY_PLAN.md)

## 真机接续准备

使用 Windows 版 Chrome for Testing 137.0.7151.119 补跑同一候选的 23 项移动端检查，零失败、零跳过。137 与平板上次记录的 Android WebView 同主版本。原始日志为工作树根目录的 `android-chromium-137.log`。[Chrome for Testing 版本索引](https://googlechromelabs.github.io/chrome-for-testing/)

已准备专用测试库 `.local/android-m4-m5-device/MathsembleMobileM45QA/`，固定候选三件套和夹具文件摘要。用例覆盖师生 HTML/PDF、MathJax、PNG 与 SVG、强制换页、取消、同名文件保护、媒体归档和 Obsidian PDF 阅读器。该目录下的 `README.md` 记录设备步骤，验收结论以联机执行后保存的日志和回读样张为准。

## 2026-12-11 Redmi K60E 真机

设备为 Redmi K60E（22122RK93C），Android 12、Obsidian 1.15.1、系统 WebView 158.0.8127.92。通过 USB 将同一候选放入独立的 `MathsembleMobileM45QA` 库，安装三件套逐一核对摘要。使用 CDP 在真实 Obsidian 中驱动控件。原始记录在 `.local/android-m4-m5-device/phone-20261211/`。

| 范围 | 手机实测 |
| --- | --- |
| A4、HTML 与 PDF | 师生版各两页。PNG 与 SVG 均内联。回读 PDF 通过 A4、180 DPI 和摘要核对，逐页目检中文、分式、积分、强制换页和页脚。学生版保留填写空位，教师答案只在教师版显示 |
| 取消、同名与归档 | 阻塞一张合成题卡的读取后取消导出，未新增文件。原本存在的同名学生 HTML 摘要未变，新版使用 `_2` 文件名。教师 HTML 的媒体归档保存的 PNG 与源附件字节一致 |
| 离线重导 | 将当前 WebView 置于离线后重新打开预览并保存学生 PDF，共两页，SHA-256 与在线样张完全一致。这项核对使用已启动的 Obsidian，会话结束后确认 WebView 恢复在线 |
| 账本与材料包 | 用真实界面登记、撤销并检查筛选恢复，核对账本原文快照。材料包用合成文件输入在手机上导入，确认方案及 PNG/SVG 映射、附件字节与原件保留 |
| 配额与 v4 | 在移动端题型选项中筛选和勾选「填空」，将本题固定到配额行，生成并应用 1 项配额和锁定。8.25 分更新生成 v4 并保留锁定，编译保留题卡两部分，验收后恢复原编排状态 |
| 手机触控 | 通过 Android 触控事件点击「预览 A4」和「返回编排」。首开显示学生版两页，返回后关闭预览 |
| PDF 阅读与分享 | Obsidian 的「打开已保存的 PDF」打开实际教师文件。「共享」打开手机系统选择器。系统打印预览和出纸未确认 |

本组两页 PDF 的保存耗时约 26.6–26.7 秒，含复读来源和写盘。测量来自这台手机的合成样张。回读时共核对 14 份文件 SHA-256，包含源卡与附件、方案、输出、在线和离线 PDF、归档图片及材料包和导入附件。完整触控矩阵、第三方 TikZ 插件、Android 16 平板和打印服务仍需单独验收。
