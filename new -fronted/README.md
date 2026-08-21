# Tele API Relay — Apple 风格独立前端方案

本目录是 Telegram Mini App 的纯前端重设计稿，采用黑、白、石墨灰和银色构成的简约 Apple 产品页风格，与生产应用完全隔离。

## 目录内容

- `index.html`、`styles.css`、`app.js`：全新 Apple 风格静态原型。
- `original/`：改版前 Mini App 前端文件的原样备份，仅供对照，不会被新版页面加载。

新版根目录**不会**加载 Telegram Web App SDK，也不会发起网络、身份验证、支付、数据库或 `/api/*` 请求。导航、模型选择、主题、弹层和提示均为浏览器本地演示；余额、用量、密钥、活动记录和模型目录都是示意数据。

## 本地预览

可以直接双击 `index.html`，或从仓库根目录运行：

```powershell
python -m http.server 4174 --directory "new -fronted"
```

然后访问 `http://127.0.0.1:4174/`。

## 设计方向

视觉系统强调留白、系统字体、克制的玻璃与金属质感，以及每个区域只有一个明确操作。信息架构收敛为 Overview、Models、Account 三个页面。

这是设计原型，不是生产前端替代品。确认设计方向后，才应单独规划与现有后端的接入。
