# EyPc

Tool: codex

EyPc is a uTools plugin for cross-platform PC capability calls. The initial MVP includes:

- Port process scan, search, multi-select, normal terminate, and force kill.
- File/folder favorites with groups, tags, colors, tree view, open, reveal, and remove-from-favorites.
- Feature entries for main, ports, favorites, and settings.
- Command/keybinding runtime inspired by EzClipboard.

## Commands

```bash
npm run install:dependencies
npm run verify:plan       # preview affected guards
npm run verify            # run the same changed-core entry used by CI
npm run verify:core       # explicitly run the registered core inventory
npm run build
npm run serve
```

依赖安装和 CI 继续依据 `packageManager` 使用锁定的 pnpm。`npm run install:dependencies` 会优先复用匹配版本的 pnpm，找不到用户级 pnpm 时通过 Node 自带的 Corepack 入口启动。Codex Environment 的 Build 与 Serve Action 使用 `npm run build` 和 `npm run serve`，这样 GUI shell 不需要额外加载用户的 `PNPM_HOME`，Action 也能复用项目本地 `node_modules`。`npm run build` 首先校验这些 Environment 命令，防止配置被重新生成后静默回退到 `pnpm run build`。

普通开发和 PR/push 使用同一[核心验证入口](vibe/knowledge/verification-map.md#变更触发与执行入口)。`test` 与 `verify:full` 保留为显式扩大验证范围时的入口；不自动用于未知变更兜底。

## Runtime

[L-主目录待发布记录](vibe/specs/PROJECT_STATUS.md#events-release-261223) 记录本次备用同步与构建清单变更、构建身份和安装后验收范围。

最终交付前由主控按 [L-发布前自动归并](vibe/rules/documentation.md#release-integration) 核清本批来源，在主目录交付 `build/`。单独运行 Build 不改动分支。Serve 保留上次正式构建的 `build/` 目录。

Use [public/plugin.json](public/plugin.json#L1) in uTools Developer Tools during development. `npm run build` emits the complete publishable plugin directory under `build/`. The internal Vite staging directory remains `dist/`.

## Loaded core version

From the checkout root:

```bash
node scripts/read-eypc-task-state.mjs --check-version
```

Optional `--dir=<endpoint-directory>`. The command reads a local snapshot and confirms the loaded identity from its handshake. See [runtime adapter](vibe/rules/project-runtime.md#loaded-core-version-check).

## Windows 安装包桌面传送

固定入口为 [send-latest-upxs-to-windows.py](scripts/send-latest-upxs-to-windows.py#L1)：

```bash
python3 scripts/send-latest-upxs-to-windows.py
```

按修改时间选取 `~/Downloads/EyPc-*.upxs` 的最新普通文件，通过已有 SSH 连接传到 `kmserver01` 当前用户的实际桌面目录，同名替换；先核对上传摘要，再替换并复核 SHA-256 和字节数。相同摘要不重复传送。此入口只分发安装包，不安装或重启插件。

可用 `--source /绝对路径/EyPc-1.2.7.upxs` 指定包，或用 `--dry-run` 只检查来源与目标。macOS 若限制 Downloads 直接读取，脚本通过 Finder 仅复制所选安装包到临时目录；仍被系统阻止时会停止，不改变系统权限设置。

## Window Jump

- A row represents one independent OS root window. Browser tabs, IDE editors and proven native child surfaces stay inside that row; changing their title does not break favorites or slots.
- On macOS, a preload-session cache resolves each exact root to its display/Space. Slot activation switches only the target display, so another display's current Space remains independent.
- Finder/Explorer always appears as an expandable parent with each independent file-manager window beneath it. Press `ArrowRight` to expand/enter a child and `ArrowLeft` to return/collapse.
- Right-click first focuses the row and opens the existing contextual panel. File-manager parents can activate, expand, favorite, list-pin, rename and bind slots, but cannot bulk-close or page-topmost children.
- A missing current-Space inventory row is retained as temporarily unobserved. Only an exact native `gone` probe clears the saved locator; replacement stays explicit and a slot-originated recovery changes that slot only. Titles are recognition hints only.
