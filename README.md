# 任务驿站

团队创建任务、跟进协作、提交成果并由指定成员验收。此仓库以正式站 20261217023344 的运行清单为起点，包含配套测试。正式站的企业微信配置、运行环境、业务数据和附件独立管理。

## 新建任务

在「全部任务」点「新建任务」，或在新建对话里点「手动填写」。填写名称、目标和「交付物与验收标准」，选定负责人、指定验收人以及一个提交截止时间（北京时间）。验收人和负责人须为不同成员。草稿核对页也使用同一组字段。

手动发布或确认草稿时，接口接收 `requirements`。服务端将同一份内容写入已有交付约定和验收清单，旧客户端仍能分别提交 `deliverable`、`criteria`。新表单不设验收期限。历史任务上已约定的验收期限、分开的内容和授权自验规则继续有效。

## 隔离开发与测试

- 使用 Node.js 22.18 或更高版本。运行 `npm run dev` 启动回环地址上的演示站。演示账号仅用于虚构数据。
- 助手文档导出依赖 `.local/dsh-venv/bin/python`。可用 `python3 -m venv .local/dsh-venv` 创建，再用 `.local/dsh-venv/bin/python -m pip install -r assistant/requirements.txt` 安装依赖。
- `npm test` 在临时库中运行回归测试。对话使用模拟模型。未指定 `MINUTES_SAMPLE` 时跳过依赖原始会议表的单项测试。
- 浏览器回归需要 Playwright 和 Chrome。设置 `STATION_TEST_PLAYWRIGHT` 为 Playwright 包路径，`STATION_TEST_BROWSER` 为 Chrome 可执行文件路径，执行 `node --test test/*.test.mjs test/task-table-browser.mjs`。

## 发布

用 `shasum -a 256 -c SHA256SUMS` 核对运行文件。部署仅使用清单中的文件及清单本身。沿用服务端运行环境和凭据，不在运行目录中放入 Git 历史、测试或本地工作区。保留现行企微身份及服务覆盖配置。前后端须一同发布。GitHub 推送本身不会触发上线。
