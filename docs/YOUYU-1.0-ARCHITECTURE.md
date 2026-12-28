# 有鱼 1.0 技术方案与 MySQL 演进

状态：1.0 RC，单拥有者自托管版本。保留 /app/fm、原数据库文件、既有账户 ID、账本和日终快照，不重新初始化生产数据。

## 技术选型与当前约束

- 当前 Node.js（生产 Node 24），JavaScript，内置 node:sqlite DatabaseSync，原生 HTML/CSS/JavaScript。现阶段不引入额外运行时依赖。
- SQLite WAL 是单主机、单写者模型，适用于个人使用。MySQL 8.4 LTS / InnoDB 是后续多用户、连接池和高并发的迁移目标，不是当前已接通的数据库。
- 存量代码目前统计约 170 处 db.prepare，35 处 db.exec，31 个 CREATE TABLE，6 个触发器。SQL 方言、同步事务、快照触发器、REAL 精度和测试才是迁移成本来源，而不是文件大小。
- 迁移必须以业务契约为边界，禁止把 SQL 或同步 Statement 传给业务服务。应使用异步 Repository 和 UnitOfWork，逐域提取，不以 ORM 代替业务一致性。
- 本次新增 data-center repository 的 list()/apply() 是异步 API 边界，内部 SQLite adapter 提供原子写入。部署器目前只拷贝四个运行时文件，故此版本仍放在 server.js 内；后续调整构建/部署器后独立到模块。旧账本仍直接使用 SQLite，尚未完成全局抽象。

## 领域规划

| 领域 | 数据职责 | 演进 |
|---|---|---|
| household / identity | 身份、家庭成员、授权、租户隔离 | 当前 owner_label 只是标签，不是鉴权；正式商业化前必须实现 |
| accounts / sources | 账户、机构、来源、资产与负债 | 新增有版本校验的来源元数据和余额核对 |
| ledger | 收支、转账、还款、不可重放交易 | 原功能保留；下一阶段 Repository + 事务 |
| investments | 持仓、交易、投资现金 | 禁止余额核对绕过投资账本 |
| valuation | 行情、汇率、净值、快照 | 保持原来估值时间口径；规则迁到可测试服务 |
| ingestion | 输入、原始记录、字段映射、预览、去重 | CSV 与现有截图入口；未来 Adapter 接入官方授权接口 |
| assistant / risk | 事实查询、风险解释、建议 | AI 与写入职责分离；用户确认与最小数据范围 |
| audit | 重试、操作审计、对账 | 新增事件表；后续用户身份与全局日志 |

## 数据中心契约

GET /api/data-center 返回现有活跃账户及来源标签、核对时间、版本和是否允许余额核对。POST /api/data-center/accounts/:id 接受 action metadata/reconcile、requestId、expectedVersion、confirm:true 及对应字段。相同 requestId + 相同规范化请求返回成功；重用不同内容返回 409；版本不符返回 409。账户余额与审计同事务；不伪造流水。新增表 youyu_account_sources 与 youyu_source_events 仅追加 schema，不修改存量表结构；账本原始金额仍 REAL，提交金额按整数分记录在事件里。

来源标签不得填写银行卡号、账号密码、验证码或令牌；禁止模拟登录金融机构。银行流水与余额/基金持仓是不同事实，须避免基金、理财与银行总额重复计入。截图需裁掉身份标识；支付平台导出 CSV 需要映射到系统现有模板，不支持直接自动同步。外币和投资账本仍通过原有流程维护。

## MySQL 适配和验收

建议目标 MySQL 8.4 + InnoDB + mysql2/promise 数据库连接池，TypeScript 可以渐进采用（不在此次引入）。今后按 domains 定义异步 Repository 和事务上下文；MySQL adapter 必须复用同一事务连接，针对竞争写使用行级锁 / 乐观版本，唯一键实现幂等。事务内部不要调用外部网络。SQL 放在 adapter，显式 schema migration 和 schema_version。

类型：金额优先 BIGINT minor_units 或 DECIMAL(20,2)，基金净值、汇率、价格、股数采用按业务定义的小数位（例如 DECIMAL(24,10)），API 精确十进制字符串；不把 BIGINT/DECIMAL 静默变成 JS Number。现存 REAL 转换需逐字段定义规则，原始历史值保留，并报告舍入差异。时间采用 UTC DATETIME(6) 与明确 Asia/Shanghai 业务日。规范化版本、金额字符串和 JSON 在两个 adapter 中保持一致。SQLite ON CONFLICT / INSERT OR IGNORE / lastInsertRowid / PRAGMA / trigger / JSON functions 对应 MySQL 实现必须有双方契约测试，不直接做字符串替换。SQLite 更新触发器中的快照逻辑先提取为业务服务，并确保同一事务下的快照幂等。

建议分期：1）逐域 async 化并建立回归，5–10 人日；2）MySQL adapter / schema / contract tests，3–6 人日；3）脱敏样本迁移工具、逐账户对账、备份恢复演练、切换，3–5 人日。经验估计而非工期承诺。各阶段视现有历史数据复杂度调整。可在抽象完成后择机部署。

迁移步骤：使用 SQLite online backup（包含已提交 WAL 事务），备份与还原验证，生成仅在受控环境保存的脱敏对账清单，不上传生产数据库。MySQL 建目标 schema；离线全量导入后按表校验记录数、主外键、交易/账户/资产/负债/汇率/持仓/日终快照，记录精度差异与汇总口径。先在影子环境只读对账；切换窗口冻结写入，补齐增量后重新对账，验证正式备份和恢复。只有通过验收才切换连接；若切换后已产生新写入，需回放或恢复机制，不能简单指回旧文件。禁止没有可靠补偿的双写。

## 安全与可靠性

本次新增：会话过期、登录次数限流（单实例全局 8 次 / 15 分钟，可能拒绝合法拥有者，生产 SaaS 改为多维防滥用），有界会话数、跨站 mutation 检查（Origin Host、Sec-Fetch-Site；仍须保证反向代理保留外部 Host，HTTPS，不能当作完整 CSRF token），错误处理、页面缓存控制、基础响应安全头，新的写操作显式确认、版本校验、幂等和审计。保留现有 HttpOnly/Secure/SameSite Cookie。测试环境允许不带 Origin 的服务端客户端。现有限制：进程重启会失效所有会话，SQLite 文件本身未加密，凭据密钥仍源自应用密码，旧模块审计及精度未全部升级；不宣称满足金融级合规。

商业版上线前：租户 ID+所有查询隔离并测试越权；独立认证/MFA 与会话撤销；独立密钥管理与轮换；TLS、CSRF token、严格 CSP（当前外部 CDN 和 inline scripts 需先处理）、依赖与供应链审计；敏感字段加密、脱敏日志、权限校验、附件扫描与留存策略；定期备份/恢复、监控、告警、故障演练、任务幂等；AI 默认只读，外部模型数据最小化与明确授权。公共 GitHub 不放用户或生产数据、数据库、密钥、配置；商业化前评估私有化。正式开放数据接口须经过明确授权与隐私合规评估。

## 发布门槛

RC 仅通过独立分支和 PR 验证。合并 main 可能自动部署。必须先通过全量 CI、新增契约测试、手机/桌面浏览器回归，在备份副本验证增量 schema 与回滚，验证反向代理 Origin/Host，确认生产数据库备份和恢复，再经所有者批准发布。不要直接操作生产数据库。参考官方文档：https://dev.mysql.com/doc/refman/8.4/en/precision-math-numbers.html 及 https://sqlite.org/wal.html 。
