# 安装 Mat Agent Team（Mac）

适用于 Apple 芯片的 Mac（M1 及以后），macOS 12 或更新。

## 1. 安装

1. 双击 `Mat Agent Team_x.y.z_aarch64.dmg`。
2. 把 **Mat Agent Team** 拖到 **应用程序** 文件夹。

## 2. 第一次打开

这个 App 还没有苹果的开发者签名，所以 macOS 第一次会拦一下。只需要做一次：

1. 在「应用程序」里双击 **Mat Agent Team**。
2. 出现「无法验证…」的提示时，点 **完成**（不要点「移到废纸篓」）。
3. 打开 **系统设置 → 隐私与安全性**，往下滚到「安全性」。
4. 找到「已阻止 Mat Agent Team…」，点 **仍要打开**，输入密码确认。

以后双击就能直接打开。

如果上面的按钮没有出现，可以在「终端」里运行这一条，然后再双击 App：

```bash
xattr -dr com.apple.quarantine "/Applications/Mat Agent Team.app"
```

## 3. 第一次启动要等一下

第一次打开会显示「正在准备运行环境」：App 在下载 Python 和它需要的组件。

- 需要联网，大约 1–2 分钟
- 只有第一次需要；之后几秒就能打开

如果失败了，窗口里会写原因，点 **重试** 即可。

## 4. 让它能跑任务

App 需要一个模型来工作，二选一：

- **用云端模型**：点右上角的齿轮 → 在 API key 里粘贴你的 key → 关闭设置 → 在窗口底部状态栏选择对应的服务商。
- **用本地模型**：安装并启动 [Ollama](https://ollama.com)。

没有配置好之前，窗口顶部会有一条提示告诉你还差什么。

## 常见问题

| 问题 | 怎么办 |
|---|---|
| 提示「已损坏，无法打开」 | 运行上面第 2 步里的 `xattr` 命令 |
| 一直停在「正在准备运行环境」 | 检查网络；关掉 App 重新打开会从头再试 |
| 想看详细日志 | `~/Library/Logs/dev.matagent.desktop/backend.log` |
| 数据存在哪里 | `~/Library/Application Support/dev.matagent.desktop/` |
| 怎么升级 | 装新的 dmg，覆盖旧的 App。数据会保留 |
| 怎么彻底卸载 | 删除 App，再删除上面的数据文件夹和日志文件夹 |
