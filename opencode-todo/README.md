# opencode-todo

把 `pi-cc-todo` 的任务操作接到 OpenCode V2。服务端、桌面胶囊和 TUI 侧栏属于同一个插件，目标版本为 OpenCode 2.6.7。

## 行为

- `todo` 支持 `create`（单项或批量）、`update`、`list`、`get`、`delete` 和 `clear`。任务有独立编号，依赖引用和状态变更由原 Pi reducer 校验。
- 清单保存在运行会话的 OpenCode 服务上，重启和压缩上下文后可继续使用。整批完成后，在下一次真正开始执行时归档并清空重置编号从 `#1` 开始；可通过插件选项配置 `clearCompletedOnNewBatch: false`，或 `keepCompleted: 2`（保留最近 N 条已完成任务并继续递增编号）。
- 桌面输入框上方显示当前任务，点击胶囊打开清单（存在前置依赖时显示 `#编号` 与依赖关系）。TUI 的会话侧栏显示同一份状态。
- 插件注册 `todo` 后从工具列表移除内置 `todowrite`，沿用其权限规则。保留 `experimental.todo: true`，停用本插件即可恢复内置工具。

## 安装

通过 npm 安装（适用于 OpenCode V2，已在 2.6.7 验证）：

```sh
opencode plugin add @tarnish233/opencode-todo
```

从源码安装时，在 OpenCode 的 `plugins` 中引用本仓库的 `opencode-todo/` 目录，或让 `~/.config/opencode/plugins/opencode-todo` 指向它。插件目录内的 `shared` 通过相对软链接指向仓库根目录的 `core/`，因此源码安装需要完整检出并保留该软链接。

远程部署或发布时，在仓库根目录生成自带共享源码的独立包目录：

```sh
package_dir="$(npm run --silent build:opencode)"
npm pack "$package_dir"
```

也可直接将生成的包目录复制到服务器，再在 OpenCode 的 `plugins` 配置中引用该目录。桌面首次加载时通过 OpenCode 的插件信任提示。远程会话的待办由远程服务保存；合用源码不合并 Pi 和 OpenCode 的会话数据。

回退时移除 `plugins` 中的安装路径、解除安装软链接，或配置 `"-opencode-todo"`；保留 `experimental.todo: true`，内置 `todowrite` 会重新注册。桌面设置里的开关只控制桌面界面部分。

## 开发

在仓库根目录运行：

```sh
python3 opencode-todo/tests/integration.py
# 可选：验证独立包目录，而不是源码安装
OPENCODE_TODO_PLUGIN="$package_dir" python3 opencode-todo/tests/integration.py
```

测试在隔离的 OpenCode 服务上验证工具注册、并行写入、依赖校验、会话恢复、压缩、归档和原生工具回退。

分叉从 OpenCode 可读的 Todo 快照恢复任务；压缩前的快照可能不在插件可读的会话上下文窗口内。桌面和 TUI 的 Todo 界面移植自 OpenCode 2.6.7，按 [MIT 许可证](LICENSE) 分发。
