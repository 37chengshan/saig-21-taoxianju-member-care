# 陶仙居 · 老顾客复购与防骚扰运营助手（订单 #21 独立运行仓库）

## 一键启动
```bash
./start.sh
# 默认端口 4191（支持 PORT 环境变量调整，配置 OPENDESIGN_API_KEY 自动启用 deepseek-v4.1-flash-eco 在线协同）
```

## 自动化验收测试
```bash
python3 -B ./tests/test_acceptance.py --only 21
```

环境变量模板见 `./env.example`，配套智能体插件源码位于 `./hub-plugin/agents/21-member-repurchase/`。
