## 提交与发布

完成本次请求的改动后，运行 `npm run build`，并暂存、提交本次改动。首次使用本地克隆时运行 `git config --local core.hooksPath .githooks` 启用项目钩子。

在 `main` 上提交后，钩子会推送到 `origin/main`。发布任务以本地提交、GitHub 分支和 Vercel 生产部署的 SHA 相符为完成条件。功能分支按需推送做预览。遇到远端分歧先核对变更，保留双方历史。
