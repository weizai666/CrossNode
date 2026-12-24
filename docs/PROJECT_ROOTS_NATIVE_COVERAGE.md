# 多文件夹项目的原生接口覆盖记录

2026-12-23，在 Windows 开发环境核对。这里记录已有接口的使用变化，不改写原始版本的机器清单和采集结果。

| 入口 | 上游依据与本机核对 | 本次实现与验收边界 |
| --- | --- | --- |
| Claude Code、TypeScript Agent SDK | 本机 CLI 2.1.357。[官方 CLI 参数](https://code.claude.com/docs/en/cli-reference#cli-flags)、[CLI 档案](claude-native-reference/CLI.md)、[SDK 0.3.312 声明](claude-native-reference/SDK-INVENTORY.md) | 普通原生直启使用 `--add-dir` 和多个独立路径参数。SDK 选项映射 `additionalDirectories`。已隔离验证直启参数生成及受限模式排除，未实测 SDK 读写。 |
| Codex App Server | 本机 0.180.0 的 `app-server generate-json-schema --experimental` 已核对 `SandboxPolicy.workspaceWrite.writableRoots`。[官方文档](https://developers.openai.com/codex/app-server/)、[协议清单](codex-native-reference/app-server-inventory.json) | 现有 `turn/start` 及需要切换权限时的 `thread/settings/update` 携带合并的路径数组，保留网络和临时目录限制。可写目录基于启动时的 `config/read` 配置或独立读取的默认策略。若恢复线程仍携带已撤销路径，先更新权限并核实回执。命名权限配置与显式沙箱互斥，保持原配置。策略生成和旧权限回归通过，未用真实模型验收。 |
| Antigravity CLI | [官方 ACP 入口](https://antigravity.google/docs/cli/acp/)、[CLI 归档](antigravity-native-reference/CLI.md) 和本机 agy 1.6.3 `acp --help` 确认可重复 `--add-dir` | 仅将路径追加到本机 ACP 会话启动参数。保留独立工作目录、MCP 冲突检查、Hook 和原生文件命令拒绝策略。目录实际操作通过授权的 Crossnode 命令。未验证 `session/new` 的附加字段或真实模型行为。 |
| DeepSeek Harness | 本机 0.3.0-rc.4。[协议档案](DEEPSEEK_NATIVE_INTERFACES.md)与[公开协议类型](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/src/types.ts) | 已知 `session/working-directory/set` 会改变当前目录。未核实同时追加多个目录的独立原生接口，未切换 cwd 或扩展 Harness 协议。沿用 Host 命令沙箱和授权上下文。 |

主目录、worktree 会话与项目隔离会话（含 `workspace_jailed` 的 Swarm worker）共享项目已登记且未缺失的附加目录（`extra_roots`），修改会作用于同一组文件；`workspace_jailed` 仍严格阻断项目外任意路径且不继承宿主级 `sandbox_writable_paths`，`execution_scope` 保持 `project`。已登记的附加目录缺失时保留关联并标为 `missing: true`；缺失或被符号链接/联接替换时均不向本次原生进程或命令沙箱授予该路径（被链接替换时 `missing` 保持 `false`，并在访问阶段按目录校验失败拒绝 `PATH_UNSUPPORTED`）。跨节点会话不把执行节点路径传给原生启动器。只读或规划回合不额外授予原生写权限。已运行的原生进程在当前回合内保留其启动状态，目录变化参与下一轮的常驻进程复用判断，不改写历史会话。尚未领到回合授权的预热进程不接收附加路径。

第二期的 Crossnode 文件工具独立于各家原生启动选项。普通回合与隔离会话（含 Swarm worker）均可在 `workspace_info.extra_roots` 查看目录和缺失状态，并在当前授权范围内使用绝对路径访问已登记附加目录（含 `files_*`、`changes_*`、`artifacts_save`、`documents_read`、`images_read`、`rules_read`、`git_*`、`commands_exec`；任务浏览器本地文件预览同样放行绑定普通会话的隔离授权，而 Swarm worker 仍无任务浏览器目标与访问权限），同时项目外路径与宿主级 `sandbox_writable_paths` 仍对 `workspace_jailed` 保持硬拒。相对路径仍指向当前 checkout。只读回合可读，编辑权限沿用当前授权。管理端用已登记的完整路径作为 `root`。会话改动按节点、根目录、相对路径区分文件。跨目录撤销会检查原目录身份和文件版本。见 `tests/extra-root-tools.test.ts`、`tests/swarm-extra-roots.test.ts`、`tests/conversation-changes.test.ts` 和 `tests/local-document-host.test.ts`。

`tests/project-roots.test.ts` 检查目录与凭据隔离、参数和策略。权限与预热回归分别见 `tests/codex-native-permission-selection.test.ts`、`tests/conversation-prewarm.test.ts`，模拟 ACP 进程参数见 `tests/agent-custom-args.test.ts`。本轮没有向线上模型发消息。
