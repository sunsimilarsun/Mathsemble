# Mathsemble Mobile

Android 试点包与桌面 Mathsemble 共用题卡、组题方案和讲义格式。移动插件 ID 为 `mathsemble-mobile`，桌面插件 ID 为 `mathsemble`。课堂逐题展示默认隐藏答案，点“揭示当前答案”显示教师内容，切题恢复学生态。正式 A4 和 PDF 由 Windows 桌面插件生成。

关于两端如何共用题库、同步方案和生成师生卷，见[跨端设计说明](../docs/ANDROID_DESIGN.md)。

## 安装与使用

1. 将试点 ZIP 中的 `mathsemble-mobile` 文件夹放在 Android 库的 `.obsidian/plugins/` 下。在 Obsidian 的第三方插件设置中启用 **Mathsemble Mobile**。保留已有的桌面 Mathsemble 目录。
2. 在命令面板执行“Mathsemble Mobile: 打开选材与编排”。在“筛选 → 内容目录”填入本库的题库与知识目录，点“应用目录并刷新”。首次扫描显示进度。工作区关闭会取消扫描，之后重开可重试。
3. 选题后可切到“预览编排”，用上下移或指定位置调整，点“保存方案”。顶部“逐题投影”进入课堂展示，切到后台会关闭展示。需要 Markdown 时在“方案操作”保存引用讲义或展开副本。
4. 等库内同步完成，在电脑的“选材与编排 → 方案操作 → 已保存方案”重开。核对顺序与来源，在“预览 A4”分别导出学生版和教师版。两端离线调整同一份方案时用“另存方案”保留两份。关闭插件不会移除已写入库内的方案。
5. 题库浏览通过 Vault API 读取。宿主提供稳定的绝对库标识且支持 IndexedDB 时启用本机索引，可在命令面板执行“清除本机选材索引”。正式讲义与投影会复读题卡。

如果系统恢复了仍有修改的旧工作区，又提示需要先打开方案，请用“另存方案”保留当前草稿。之后可重新打开原文件，核对其他设备已经同步的修改。

阅读界面适合教师备课。课堂展示应从“逐题投影”打开，以学生版投影规则过滤内容。配额换题、分值与片段编辑、使用账本、归档和 PDF 的编辑或输出入口在桌面端。移动端可以读取已有 v4 方案并保留其分值与片段。

## 从源码构建

在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm --prefix mobile ci
npm --prefix mobile run build
npm --prefix mobile test
npm --prefix mobile run package
```

安装件生成在 `mobile/dist/mathsemble-mobile/`。移动入口复用定制版的选材视图、基础服务、方案编译与师生投影。链接时排除桌面操作和 PDF 宿主，生成包仅向宿主请求 `obsidian` 模块。移动样式限定在已启用 Android 插件的页面内。Windows 使用原桌面安装件即可接续。

打包命令会重新构建移动三件套，在 `mobile/dist/` 生成 `mathsemble-mobile-<版本>-<ZIP 摘要前 12 位>.zip` 和同名的 `.zip.sha256` 文件。解压后可直接将 `mathsemble-mobile/` 文件夹放入库的插件目录。打包时会从写好的 ZIP 重新读取清单、核对插件 ID 和移动标志，并逐项比较三个文件的 SHA-256。相同输入生成相同的 ZIP 摘要。

校验单使用完整 SHA-256，首行对应 ZIP，其余三行对应解压后的文件。在 PowerShell 中可使用 `Get-FileHash -Algorithm SHA256 <文件>` 逐项核对。在提供 `sha256sum` 的系统中，将 ZIP 按目录结构解压到校验单所在目录，再运行 `sha256sum -c <校验单文件名>`。
