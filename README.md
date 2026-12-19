<p align="center"><img src="docs/icon.svg" width="64" alt=""></p>
<h1 align="center">陶仙居熟客助手</h1>

顾客可以只领券、不收提醒；店主能看到有多少人来过第二次，也能查清积分和券用到了哪一单。

[▶ 在线体验](https://taoxianju.citygenius.top/?tab=members) · [🏠 数命平台总站](https://hub.citygenius.top/) · 演示视频：待补

## 对照赛题

### #21 · 要做什么

| 要求 | 实现方式 | 状态 |
| --- | --- | :---: |
| 顾客自愿加入会员，积分、生日券 | 会员页可登记昵称和生日，入会送 20 积分，符合月份条件时发放生日券。 | ✅ |
| 按顾客同意的方式发到店提醒，随时可退订 | 入会时可选免打扰，支持退订并保留积分。提醒只写模拟日志；接口省略授权字段时默认同意，不能直接用于真实触达。 | ⚠️ |
| 店主看得到复购率 | `/api/members/stats` 按购买人数和复购人数计算比例，在店主总览显示。 | ✅ |

### 验收标准

| 标准 | 分值 | 实测证据 |
| --- | ---: | --- |
| 入会和退订都一步完成 | 35 | `python tests/test_acceptance.py --only 21`：入会、退订各调用一次；退订保留 30 积分。 |
| 积分和券核销正确 | 30 | 18 元订单抵 8 元，实收 10 元、积 10 分；重复用券被拒。另一账户兑券扣 50 分后余 16。 |
| 复购率统计正确 | 20 | 样本中购买过的会员 20 人，其中 12 人至少买过两次，复购率 60%。 |
| 说明完整 | 15 | 未授权样本 2 人全部被拦，退订后再次尝试也被拦；违规文案返回 400。 |

### 验证免打扰

用虚构昵称入会，主动选择不接收任何提醒，尝试一次模拟提醒，核对跳过人数和日志。再用已授权的模拟会员退订，确认积分保留。

## 架构

![陶仙居熟客助手架构图](docs/architecture.png)

- 前端：`web/app.js` 用原生 JavaScript 管理会员列表、授权筛选和复购统计。
- 后端：FastAPI 的 `/api/members` 系列接口调用 `engine/membership.py`；下单用券由 `engine/ordering_agent.py` 核对。
- 存储：`data/taoxianju.db` 中的 SQLite 表保存会员、订单、积分和券；`notify_logs` 记录模拟结果，不代表微信或短信送达。
- 模型：共用服务的 OpenDesign `deepseek-v4.1-flash-eco` 用于点餐推荐；会员授权、积分和复购率均由本地规则处理。

[下载交互架构图](docs/architecture.html)（保存后用浏览器打开）

## 快速开始

使用 Python 3.12，在仓库根目录执行：

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python tests/test_acceptance.py --only 21
bash start.sh
```

打开 [本地工作台](http://127.0.0.1:4191/?tab=members)。端口可用 `PORT` 调整。

配置项见 [.env.example](.env.example)。可在运行脚本前设置 `HOST`、`PORT`、`OPENDESIGN_API_KEY`、`OPENDESIGN_BASE_URL`、`SAIG_OFFLINE`。不配置在线模型也能运行门店业务。

## 目录结构

<details>
<summary>展开两层源码目录（省略依赖、缓存和构建产物）</summary>

```text
.
├── .env.example
├── .gitignore
├── README.md
├── docs/
│   ├── architecture.html
│   ├── architecture.png
│   └── icon.svg
├── engine/
│   ├── __init__.py
│   ├── db.py
│   ├── membership.py
│   ├── ordering_agent.py
│   └── voice_bookkeeping.py
├── env.example
├── fixtures/
│   └── voice_cases_15.json
├── hub-plugin/
│   └── agents/
├── requirements.txt
├── server/
│   └── app.py
├── shared/
│   └── taoxianju.schema.json
├── start.sh
├── tests/
│   └── test_acceptance.py
└── web/
    ├── app.js
    ├── index.html
    ├── photos/
    └── styles.css
```

</details>

## 合规与红线

- **未经顾客同意不发任何消息**：本提交的网页首选微信提醒，未取得明确授权时必须主动选择不接收；提醒前检查授权、退订和渠道。`MemberJoinReq.consent_notify` 缺省为真，外部接入必须显式传入顾客选择，接通真实渠道前应改为默认拒绝。

## 截图

当前仓库未收录演示截图。可按上面的步骤在本地工作台复现。
