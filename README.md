<p align="center"><img src="docs/icon.svg" width="64" alt=""></p>
<h1 align="center">陶仙居熟客助手</h1>

[打开会员工作台](https://taoxianju.citygenius.top/?tab=members) · [数命平台总站](https://hub.citygenius.top/) · [演示视频](https://c.wss.ink/f/yqw4wa0xu1n)（有效至 2026 年 12 月 26 日） · [架构图](docs/architecture.png)

![陶仙居熟客助手架构图](docs/architecture.png)

## 多人同时访问

会员、积分、优惠券和复购统计由同一家店共享。请各用不同的模拟会员，避免同时为同一会员兑券或修改提醒设置；若入会提示失败，先刷新名单再重试。

## 入会和领券

顾客填写昵称和生日月日，一次提交即可入会，获得 20 积分。符合生日条件的会员可领取生日券。18 元订单抵扣 8 元后实付 10 元，新增 10 积分。同一张券只能用一次，满 50 积分可换券。

## 到店提醒

顾客可以只领券、不接收提醒。每次提醒都按会员的授权、退订状态和渠道筛选。顾客可一步退订，保留已有积分和有效券。演示版只在店内记录模拟结果，不向顾客发送微信或短信。

## 复购统计

店主可查看购买一次、两次和三次以上的人数。复购率按购买至少两次的人数除以购买过的人数计算。24 位模拟会员中，20 位有消费记录，其中 12 位再次购买，复购率为 60%。

## 操作截图

[复购统计](docs/screenshots/01.png) · [加入会员](docs/screenshots/02.png) · [取消提醒](docs/screenshots/03.png) · [提醒记录](docs/screenshots/04.png) · [手机会员卡](docs/screenshots/05.png)

## 本地运行

使用 Python 3.12，在仓库根目录执行：

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
bash start.sh
```

打开[本地页面](http://127.0.0.1:4191/?tab=members)。运行单元测试用 `pytest`，检查代码用 `ruff check .`。

[交互架构图](docs/architecture.html) · [网页](web/) · [接口](server/) · [业务规则](engine/) · [测试](tests/)
