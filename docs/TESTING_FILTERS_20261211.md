# 选材筛选与配额蓝图验收

2026 年 12 月 11 日的候选保留桌面版本 0.7.1-sum002.3 和移动版本 0.1.0。与本次本地验收对应的 Android 安装包为 `mathsemble-mobile-0.1.0-24e19c80b3f1.zip`。

| 产物 | SHA-256 |
| --- | --- |
| Android ZIP | 24e19c80b3f1652cd7a3fb162012fc80625c07fdfa7184bbccfecf0fc946d6c8 |
| Android main.js | 630fd8775bbe906d0e11c465c2fc4f1e3390ab8516f61d48c37c67d81c8e0d65 |
| Windows main.js | d60ccbf78cca9156ce2701ef6a2d8203924113c418abcd7a7fafece2ebd713fc |

桌面全量测试 1,184 项通过，移动安装件和 PDF 的 24 项测试分别在 Chrome 159、137 通过，各次均零失败、零跳过。

联想 TB321FU（Android 16、WebView 137）和 Windows 均以独立 Obsidian 1.15.1 测试库验收。平板触摸搜题族，使用 Gboard 拼音搜知识点，输入搜索词时保留原题目列表，点选目标后按题族或知识筛题。平板通过界面保存并重新打开“高一上 / 集合 / 集合运算”两题配额蓝图，在五道合成题中挑出主小节与关联小节各一题。单独不满足阶段、章或节的三道题均排除。两道题完成入卷、保存。Windows 从回读副本重新打开平板方案、复核运行记录，按相同种子得到相同顺序。蓝图、方案和运行记录在设备、回读文件及桌面使用后的副本上哈希一致。

来源为独立测试记录 `filter-blueprint-20261211/验收记录.md`、`tablet/quota-verify.json`、`windows/outputs/final-verification.json` 和 `regression/README.md`。
