# Suggested next prompt

[简体中文](README.md)

Get a suggestion in the empty composer after a completed turn. Press **Tab** to copy it into the focused draft and review it before sending.

## Compatibility

Verified with DSH 0.4.0-rc.2 through source review, automated checks and isolated Web loading. Desktop testing is pending.

Requires Node.js `^24.22.3 || >=26.13.1`.

## Install and try it

In DSH Desktop, open **Plugins → Add plugin → Git repository**, paste this URL, then fully quit and restart DSH. This fork keeps the original package name `@studyzy/dsh-suggest-prompt`. Replace the installation source if the upstream version is already installed.

```text
https://github.com/iBobby-DSH-Plugins/dsh-suggest-prompt.git
```

Suggestions use additional model calls and may incur charges. By default the plugin sends the last user message and final answer to the session model. It filters common credential formats but may miss sensitive content. It stores suggestions separately from the session log.

1. Choose a provider, model and shortcut in **Plugins → My plugins → Prompt Suggestions → Settings**, or keep the defaults.
2. Ask for a plan before making changes. When the answer is complete, you may see “Go ahead with this plan” in gray.
3. Press **Tab** or click **Accept** to edit the suggestion. Start typing to dismiss it. The composer stays blank if no suitable suggestion is available. Click **Suggest** to try again.

## Documentation

[Usage and troubleshooting (Chinese)](https://github.com/iBobby-DSH-Plugins/dsh-suggest-prompt/blob/main/USAGE.zh.md) · [Development and verification](https://github.com/iBobby-DSH-Plugins/dsh-suggest-prompt/blob/main/CONTRIBUTING.md)

## Credits and license

This fork is based on [studyzy/dsh-suggest-prompt](https://github.com/studyzy/dsh-suggest-prompt) and retains the original copyright and [custom MITNC-1.0 license](LICENSE), including its restrictions on Anthropic and Claude.
