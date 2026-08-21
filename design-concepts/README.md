# Tele API Relay 首页三案

这是独立于生产页面的可运行前端原型。`index.html` 是统一入口，页面内可以横向比较三种首页转化路径：

- A：模型超市型——先选模型。
- B：任务匹配型——先描述创作目的，再推荐模型。
- C：价格冲击型——先突出低至官方价 `0.1×`，再进入模型价格榜。

本目录不会被当前 Mini App 的入口引用，也不会影响现有 `index.html`、`styles.css` 或 `app.js`。

三个方案共享本目录的 `styles.css` 与 `app.js`，其中包含模型搜索、分类筛选、选择状态、任务推荐和价格方案搜索等纯前端演示交互，不连接生产后端。

价格倍率、官方参考价和节省比例目前属于设计示意。生产实现前，应在模型数据中加入：

- `officialInputPrice`
- `officialOutputPrice`
- `priceRatio`
- `comparisonSource`
- `comparisonUpdatedAt`

本地打开：从仓库根目录运行静态服务器，然后访问 `/design-concepts/`。
