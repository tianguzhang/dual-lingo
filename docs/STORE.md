# 上架浏览器扩展商店

本文是提交清单，不是承诺。商店政策会变，提交前以官方文档为准。

- Chrome Web Store：[注册开发者账号](https://developer.chrome.google.cn/docs/webstore/register)（一次性 $5）· [发布流程](https://developer.chrome.google.cn/docs/webstore/publish)
- Microsoft Edge Add-ons：[注册与发布](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/publish/publish-extension)（注册免费）· [开发者注册](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions/publish/create-dev-account)
- Firefox AMO：可选，MV3 支持与 Chrome 有差异，需要单独适配。

## 一、已经准备好的东西

| 材料 | 位置 |
| --- | --- |
| 可上传的扩展包 | Release 里的 `dual-lingo-x.y.z.zip` |
| 128×128 图标 | `icons/128.png`（已在包内） |
| 商店截图（1280×800） | `docs/store/screenshot-1..4.png` |
| 隐私政策（公网可访问） | https://tianguzhang.github.io/dual-lingo/privacy.html |
| 源码与许可证 | 本仓库，AGPL-3.0 |

商店截图要求 1280×800 或 640×400，最多 5 张；当前 4 张可直接用，第 4 张是 GitHub 页面实拍。

## 二、Chrome Web Store

1. 用 Google 账号登录 [开发者信息中心](https://chrome.google.com/webstore/devconsole)，同意协议并支付一次性 $5 注册费（按账号收，不按扩展收）。
2. 账号设置里开启两步验证（发布必需），填写发布者名称与联系邮箱。
3. 「新增项目」上传 zip。包内不能有 `_metadata`、`.git`、`node_modules`。
4. 填写商品详情：
   - 名称：`双译 · 本地模型双语翻译`（≤75 字符）
   - 简短说明：`用自己的模型翻译网页：Ollama / LM Studio / 任意 OpenAI 兼容接口，无会员墙、无网关、无上报。`（≤132 字符）
   - 详细说明：可直接用 README 的功能表
   - 类别：工具 / 生产力
   - 语言：中文（简体）、English
   - 截图：`docs/store/` 四张
5. 「隐私权规范」标签页：
   - 单一用途：`把网页文本翻译成用户选择的语言，翻译请求直接发送到用户自行配置的模型服务。`
   - 权限理由：
     - `host_permissions <all_urls>`：需要在用户访问的任意网页中读取可见文本并插入译文。
     - `storage`：保存服务地址、术语库与翻译缓存，均在本机。
     - `contextMenus`：提供右键「翻译选中文本」入口。
     - `activeTab` / `scripting`：用户点击图标或按快捷键时向当前页注入脚本。
   - 远程代码：选「否，未使用远程代码」。
   - 数据使用：勾选「网站内容」，用途仅为「单一用途」，声明不出售、不用于不相关用途、不用于判定信用度。
   - 隐私政策 URL：填上面的 GitHub Pages 地址。
6. 提交审核。审核期间可以继续用「不公开」范围做测试安装。

## 三、Microsoft Edge Add-ons

1. 用 Microsoft 账号登录 [Partner Center](https://partner.microsoft.com/dashboard)，注册 Microsoft Edge 计划（个人账号免费）。
2. 新建扩展 → 上传同一个 zip（Chromium 内核，无需改代码）。
3. 填写 Store listing（名称、描述、截图）、Properties（类别、支持链接）、Privacy（隐私政策 URL、数据使用）。
4. 「Notes for certification」写清测试方式：
   ```
   无需登录。安装后打开设置页，翻译服务默认预置 Ollama http://127.0.0.1:11434；
   若本机无 Ollama，可在「翻译服务」里添加任意 OpenAI 兼容地址。
   主功能：打开任意网页按 Alt+A 触发整页翻译。
   ```
5. 发布。Edge 的审核通常比 Chrome 快，但仍以实际为准。

## 四、上架前自测清单

- [ ] 用 zip 在干净的浏览器 profile 里「加载已解压的扩展程序」，能正常翻译
- [ ] `grep -r "sk-" .` 无任何真实 Key
- [ ] manifest 版本号已递增
- [ ] 设置页「关于」里的仓库地址可点开
- [ ] 隐私政策 URL 返回 200
- [ ] 截图尺寸为 1280×800
- [ ] 描述里没有堆关键词、没有「最好用」这类绝对化用语

## 五、常见被拒原因与规避

| 原因 | 我们的情况 |
| --- | --- |
| 权限与功能不匹配 | 四个权限都有实际用途，理由已写好 |
| 单一用途不清晰 | 只做「网页翻译」，划词/悬停是同一用途的入口 |
| 远程代码 | 无，全部逻辑在包内 |
| 隐私披露不全 | 已声明「网站内容」的用途与流向 |
| 描述堆砌关键词 | 按功能写，不列关键词 |
| 缺少隐私政策 | GitHub Pages 已托管 |
