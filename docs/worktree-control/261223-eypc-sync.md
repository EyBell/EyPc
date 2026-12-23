# EyPc 桌面直连恢复与离线同步

本批以主线 `1b9fec2` 为对照。用户自行在 uTools 开发者工具中使用主目录 `build/plugin.json` 打包。仅在隔离环境测试，不操作已安装插件、真实 IPC 文件、Orca 应用或键盘。

## 验收范围

- **改动范围**　Codex 桌面连接恢复、降级同步的回读与解析、Orca 离线识别和恢复。
- **直接行为**　可用服务及时握手。对不可用服务退避，既有本地同步保持工作。只复用可核对的数据。
- **相邻影响**　关注主任务与子任务、待输入与恢复、完成和未读、Plan、首次可用快照及窗口显示。离线不能清空有效任务或伪报同步成功。
- **目标性核验**　比较相同数据下的新旧状态、处理延迟、读取及 CPU，核查桥接和内核测试、合同、预加载镜像及主线构建。
- **附带异常排查**　服务重建、终止后的迟到回调、覆盖写与换文件、断行、来源异常及恢复。
- **未验与停止**　真实客户端缺席时以受控服务检查插件行为。主目录交付停在 build，不推送、安装、重载或发布。

```json worktree-task-v1
{
  "schema": "worktree-task/v1",
  "task_id": "261223-eypc-sync",
  "control_plane": "app-root",
  "target_branch": "main",
  "repositories": [
    {
      "repo_id": "eypc",
      "base_sha": "1b9fec23365904225a30417806be62828c079e67",
      "worktree_branch": "codex/261223-eypc-sync",
      "task_owner": "docs/worktree-control/261223-eypc-sync.md",
      "head": "1b9fec23365904225a30417806be62828c079e67",
      "upstream": null
    }
  ],
  "commit_mode": "verified-milestone",
  "push_mode": "current-message-only",
  "verification_state": "planned",
  "push_state": "not-authorized",
  "integration_state": "not-started",
  "next_action": "核验隔离候选，核对同步与时效，再合入本地主线。"
}
```
