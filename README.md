# 双译 · Dual Lingo

用自己的模型翻译网页。Ollama、LM Studio、llama.cpp、任意 OpenAI 兼容接口，都可以直接接进来；**没有会员墙，没有中间网关，没有用量上报**。

![弹窗](docs/popup.png)

## 它解决什么问题

浏览器翻译扩展大多把「AI 精翻」放在会员后面，即使你自备本地模型也要先付费。双译不做这层校验：请求从扩展直接发到你填的地址，翻多少、用什么模型、开不开精翻，都由你决定。

| 能力 | 说明 |
| --- | --- |
| 整页双语对照 | 段落级扫描，滚到哪译到哪，不一次性打爆本地模型 |
| 划词翻译 | 选中即译，另带 解释 / 润色 / 摘要 三个模式 |
| 悬停取词 | 按住 `Alt` 停在词上 0.3 秒，光标旁出译词 |
| 文本翻译 | 弹窗里贴一段，流式输出 |
| AI 专家 | 只追加一段风格约束，不动核心规则，小模型不会被带偏 |
| AI 术语库 | 术语先换占位符再送审，回包还原成指定译法，模型没有机会译错 |
| AI 精翻 | 开译前通读整页，产出摘要 + 语气 + 术语表，带进每一批翻译 |
| 前文参考 | 把上一段「原文 + 译文」作为参考，管相邻段落的术语一致 |
| 本地模型管理 | 自动探测常见端口，一键拉模型并保活（`keep_alive`） |
| 缓存 | IndexedDB，存在本机，可随时清空 |

导航栏、按钮、菜单这类短文案走单独的轻量通道，不跟正文混批——这是很多扩展在 GitHub 一类站点上翻不动顶栏的原因。

![设置页](docs/options-refine.png)

## 快速开始

### 1. 准备一个模型服务

Ollama（推荐，最省事）：

```bash
ollama pull qwen2.5:3b
ollama serve
```

LM Studio、llama.cpp、vLLM 同理，只要提供 OpenAI 兼容接口即可。

### 2. 安装扩展

1. 下载本仓库（`Code → Download ZIP`）并解压；
2. 打开 `chrome://extensions`（Edge 为 `edge://extensions`，Tabbit 等 Chromium 内核浏览器同理）；
3. 打开右上角「开发者模式」；
4. 点「加载已解压的扩展程序」，选择解压后的目录。

> 也可以打包成 zip 后拖入，或在应用商店安装（见下文）。

### 3. 接上模型

打开扩展设置 →「翻译服务」：

- 本地服务会被自动探测（Ollama `11434`、LM Studio `1234`、llama.cpp `8080`、vLLM `8000`），点「使用」即可；
- 缺模型时点「拉取模型」，扩展会调 Ollama 的 `/api/pull` 并显示进度；
- 云端服务（OpenAI 兼容）自己填 Base URL、API Key、模型名。

然后回到网页按 `Alt+A`，或点扩展图标里的「翻译」。

## AI 精翻是怎么做的

它不是一句「请翻译得更专业」，而是三步：

1. **通读**：取标题、最多 18 个小标题、前 1200 字正文，让模型只输出一段 JSON：`{summary, tone, terms[]}`；
2. **注入**：把摘要、语气、术语表拼进每一批翻译的 system 提示词，并标注「这是全文背景，不要输出」；
3. **复用**：结果按「标签页 + 网址 + 目标语言」缓存 30 分钟，同一页翻第二遍不再重复通读。

本地 1.8B 实测：通读约 1.2 秒，之后每批耗时基本不变。

## 隐私

- 不收集任何数据，没有统计、没有崩溃上报、没有远端配置下发；
- 配置和缓存只存在本机（`chrome.storage` / IndexedDB）；
- 译文只发往你自己填写的服务地址；
- 仓库里不含任何 API Key，云服务的 Key 需要你自己填。

完整说明见 [PRIVACY.md](PRIVACY.md)。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `<all_urls>` | 在任意网页注入译文；扩展只读取当前页可见文本，不上传页面内容 |
| `storage` | 保存设置、术语库与翻译缓存 |
| `contextMenus` | 右键菜单入口 |
| `activeTab` / `scripting` | 点击图标或快捷键时向当前页注入脚本 |

## 已知边界

- 不做 PDF、视频字幕、图片 OCR；
- 顶部产品菜单一类专有名词，模型可能坚持保留原文；
- 1.8B 级模型只能做用词层面的风格调整，整体语气重塑需要 7B 以上；
- 「仅译文」是实验性的：会包裹原文节点，个别单页应用可能布局异常。

## 开发

无构建步骤，改完代码在扩展页点「重新加载」即可。

```
dual-lingo/
├── manifest.json     MV3 声明
├── background.js     模型调用、分批、容错、缓存、术语锁定、AI 精翻
├── content.js        段落扫描、注入、懒加载、划词、悬停
├── content.css       译文样式与页内 UI
├── popup.*           工具栏弹窗
├── options.*         设置页（左侧 11 个标签）
└── icons/
```

## License

[AGPL-3.0](LICENSE)。你可以自由使用、修改、分发；如果你把它作为网络服务提供给别人使用，也需要公开修改后的源码。

---

## English

**Dual Lingo** is a bilingual web-page translator that talks directly to your own model — Ollama, LM Studio, llama.cpp, vLLM, or any OpenAI-compatible endpoint. No paywall, no gateway, no telemetry. Features: full-page bilingual mode, selection popup (translate / explain / polish / summarize), Alt-hover dictionary, streaming text translation, per-domain style "experts", termbase with placeholder locking, and a page-level "refine" pass that reads the page before translating. Licensed under AGPL-3.0.
