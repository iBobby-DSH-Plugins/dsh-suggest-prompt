# 建议提示词

[English](README.en.md)

成功完成一轮对话后，按 **Tab** 将下一句建议填入聚焦的空输入框，确认后再发送。

## 兼容性

已验证 DSH 0.4.0-rc.2 的源码、自动化检查及隔离 Web 加载，尚未完成 Desktop 实测。

Node.js 版本要求为 `^24.22.3 || >=26.13.1`。

## 安装与首次使用

在 DSH Desktop 的「插件 → 添加插件 → Git 仓库」粘贴以下地址，安装后完全退出并重新打开 DSH。此 fork 保留原包名 `@studyzy/dsh-suggest-prompt`，已有上游版本时请替换安装来源。

```text
https://github.com/iBobby-DSH-Plugins/dsh-suggest-prompt.git
```

插件会额外调用模型，可能产生费用。默认跟随会话模型，把最近一轮用户消息和助手最终回答发送给建议模型，过滤常见密钥格式。脱敏无法保证识别所有敏感内容。建议保存在插件自己的存储中，不追加到会话日志。

1. 在「插件 → 我的 → 建议提示词 → 设置」选择供应商、模型和快捷键，或保留默认设置。模型列表跟随 DSH，包含已接入的 OpenCode Go 和 Codex。
2. 例如让助手「先列出修改方案，等我确认再实施」。回答完成后，输入框可能显示灰字「按这个方案修改」。
3. 按 **Tab** 或点击「采纳」后仍可编辑。直接输入自己的内容即可忽略建议。没有合适的建议时，输入框保持空白，也可点击「生成建议」重试。

## 相关文档

[使用和排查](https://github.com/iBobby-DSH-Plugins/dsh-suggest-prompt/blob/main/USAGE.zh.md) · [开发与验证](https://github.com/iBobby-DSH-Plugins/dsh-suggest-prompt/blob/main/CONTRIBUTING.md)

## 来源与许可

本 fork 基于 [studyzy/dsh-suggest-prompt](https://github.com/studyzy/dsh-suggest-prompt)，保留原作者版权及 [MITNC-1.0 自定义许可](LICENSE)，含对 Anthropic 和 Claude 的限制。
