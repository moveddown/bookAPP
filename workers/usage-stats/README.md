# 匿名使用统计接收端

一个 Cloudflare Worker 加一张 D1 表。只收书童发来的匿名使用统计，没有查询接口。

- 能收什么由 `src/shared/usage-report.ts` 决定，应用和接收端共用这一份。多一个字段、少一个字段或选项不认识，都拒收。
- 代码不读取请求头，不读取、不保存 IP，不打印日志，也不向外发请求。
- 每份报告只存随机号、收到的周、种类、格式版本和报告字段。随机号是主键，表里没有入库先后。
- 收到周的第一天满 90 天后，这一周的原始报告全部删除。D1 的时间点恢复还会保留最多 7 天（免费版）。

## 回复

| 状态码 | 意思 | 客户端怎么做 |
|---|---|---|
| 204 | 收下了，重复的随机号也回这个 | 作废随机号 |
| 400、404、413 | 内容、地址或大小不对 | 丢弃，不再发 |
| 410 | 停止收集 | 停发 |
| 429、5xx | 太忙或出错 | 下次启动原样重发 |

404 带一个很小的网页，写明这里没有可以查看的页面。没有它，有的手机浏览器会把空回复存成空文件。其他状态都只有状态码，没有内容。

## 部署

Wrangler 用固定版本，命令里的版本号和 `export-summary.mjs` 保持一致。它带着维护者的登录运行，不要换成自动取最新版。

1. 把 `wrangler.example.jsonc` 复制成 `wrangler.jsonc`，填上域名、数据库编号和限流编号。限流编号自己定一个整数，不能和账号里别的 Worker 重复。`wrangler.jsonc` 不进仓库。
2. 在仓库根目录运行 `pnpm run build:usage-stats-worker`，产物是 `workers/usage-stats/dist/worker.js`。
3. 在本目录运行 `npx wrangler@4.169.1 d1 execute DB --remote --file schema.sql` 建表，再运行 `npx wrangler@4.169.1 deploy`。

部署后核对：

- `npx wrangler@4.169.1 d1 execute DB --remote --command "PRAGMA table_list"`：`reports` 一行的 `wr` 必须为 1。不是 1，或建表不接受 `WITHOUT ROWID`，就停止部署。普通表会留下入库先后，和隐私承诺冲突。
- 同一份合格报告发两次，都回 204，表里只有一行。
- 改坏一个字段再发，回 400，表里不增加。
- 用浏览器打开 `/report`，看到 404 页面，不下载文件。
- 控制台里这个 Worker 的日志、追踪和问题收集都关着，没有 `workers.dev` 地址和预览地址。

停止收集时，把 `wrangler.jsonc` 里的 `COLLECTION_STOPPED` 改成 `"true"`，再部署一次。不要只在控制台改，下次部署会被配置文件覆盖。

## 看数据

先用 `npx wrangler@4.169.1 login` 登录，再在仓库根目录运行：

```
node workers/usage-stats/export-summary.mjs > summary.csv
```

汇总在数据库里算好，原始报告不会下载到本机。份数向下取到整十，不足 10 份的格子不显示。`segment` 为 `ten_plus_chapters` 的行只算定稿满 10 章的人。周报按报告所属的周分开，新用户进度给保留期内的总数。

原始报告只留 90 天，要长期保留的周，在到期前导出一次。某一周的份数突然变多，或分布和前几周差很多时，不要采用那一周，接口是公开的，任何人都能伪造报告。

## 加字段

在 `USAGE_REPORT_FORMATS` 里加一个新的格式版本，旧版本至少再收 12 个月。表结构不用改。先部署接收端，再发布应用。
