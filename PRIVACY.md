# 隐私政策 / Privacy Policy

最后更新：2026-12-12

## 中文

双译（Dual Lingo，以下简称「本扩展」）是一个在本地运行的浏览器扩展。

**我们不收集任何数据。** 具体来说：

- 没有账号系统，不需要登录；
- 没有统计分析、崩溃上报、广告或任何形式的使用数据上传；
- 没有远端配置下发，扩展的行为完全由本地代码与你的设置决定；
- 不读取你的浏览历史，不记录你访问过哪些网站。

**数据存在哪里：**

- 设置、服务地址、API Key、术语库、AI 专家：保存在浏览器的 `chrome.storage.local`，只在本机；
- 翻译缓存：保存在 IndexedDB，只在本机，可在设置页一键清空；
- 导出的配置文件由你自行保存，扩展不会上传。

**数据发往哪里：**

- 翻译时，当前页面的可见文本会发送到**你自己配置的模型服务**（例如本机的 `http://127.0.0.1:11434`，或你自己填写的云端 OpenAI 兼容接口）；
- 扩展本身不经过任何中间服务器，开发者看不到你的内容；
- 如果你使用第三方云服务，该服务的数据处理方式适用其自身的隐私政策。

**权限用途：**

- `<all_urls>`：在网页中注入译文，只读取当前页面可见文本；
- `storage`：保存设置与缓存；
- `contextMenus`：提供右键翻译入口；
- `activeTab` / `scripting`：在你点击图标或按快捷键时向当前页注入脚本。

**联系方式：** 通过本仓库的 Issues 反馈。

## English

Dual Lingo is a browser extension that runs entirely on your machine.

**We collect no data.** There is no account, no analytics, no crash reporting, no ads, no remote configuration, and no browsing-history access.

**Where data lives:** settings, API keys, glossaries and experts are stored in `chrome.storage.local`; translation cache lives in IndexedDB. Both stay on your device and can be cleared at any time.

**Where data goes:** the visible text of the page you translate is sent only to the model endpoint **you configure** (e.g. `http://127.0.0.1:11434` or your own cloud endpoint). The extension has no backend; the developer cannot see your content. Third-party endpoints you choose are governed by their own policies.

**Permissions:** `<all_urls>` to inject translations into pages, `storage` for settings and cache, `contextMenus` for the right-click entry, `activeTab`/`scripting` to inject on user action.
