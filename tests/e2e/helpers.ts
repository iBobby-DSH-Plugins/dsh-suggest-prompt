/** Browser verification against the isolated DSH Web profile. */
import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import type { Locator, Page } from 'playwright'

/**
 * The composer's editable surface, once a workspace has unlocked it.
 *
 * `dsh >= 0.2.0` replaced the `<textarea>` with a Lexical `contenteditable`
 * host, so the old `textarea:enabled[placeholder=…]` selector matches nothing.
 * `[data-input-scroll]` is the editor layer's own marker and survives the inner
 * element changing again; `[contenteditable="true"]` narrows it to the live
 * (non-inert) state, which is what the workspace pick unlocks.
 * @param page - the page to query.
 * @returns a locator for the unlocked composer editor.
 */
export function composerEditor(page: Page): Locator {
  return page.locator('[data-input-scroll] [contenteditable="true"]')
}

/** OS-assigned free port, released before use (the spawned `dsh web` needs a concrete --port). */
export function probeFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') {
        probe.close(() => { reject(new Error('port probe returned no address')) })
        return
      }
      probe.close(() => { resolvePort(address.port) })
    })
  })
}

/** Resolve once `dsh web` prints its listening line (`dsh web: http://...`). */
export function waitForReadyLine(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => {
      reject(new Error(`dsh web not ready in 90s; output:\n${out}`))
    }, 90_000)
    const onData = (chunk: Buffer): void => {
      out += chunk.toString()
      const match = /dsh web: (http:\/\/[^\s]+)/.exec(out)
      if (match !== null) {
        clearTimeout(timer)
        resolve(match[1] ?? '')
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
  })
}

// The installed package entry is a button in the 0.4.0-rc.2 two-pane layout.
export async function setSuggestionModel(page: Page, provider: string, model: string): Promise<void> {
  const panel = page.getByRole('navigation', { name: '全局面板' })
  await panel.getByRole('button', { name: '插件', exact: true }).click()
  const bundle = '@studyzy/dsh-suggest-prompt'
  await page.locator(`[data-plugin-package="${bundle}"]`).getByRole('button').first().click()
  const config = page.locator(`[data-plugin-detail="${bundle}"] [data-plugin-config]`)
    .filter({ has: page.locator('#suggest-prompt-settings-provider') }).first()

  const providerSelect = config.locator('#suggest-prompt-settings-provider')
  await providerSelect.waitFor({ timeout: 10_000 })
  await providerSelect.selectOption(provider)

  // The model control is a <select> only when the provider's catalog lists
  // explicit models; a provider without one (notably `deepseek-official` in a
  // cold isolated $DSH_HOME) degrades to a free-text input. Type into whichever
  // shape rendered instead of assuming the dropdown. The catalog arrives on a
  // read the dialog issues *after* the provider changes, so the <select> can
  // briefly hold only the empty "跟随会话路由" option — wait for the model.
  const modelControl = config.locator('#suggest-prompt-settings-model')
  await modelControl.waitFor({ timeout: 10_000 })
  if (await modelControl.evaluate(el => el.tagName.toLowerCase()) === 'select') {
    await modelControl.locator(`option[value="${model}"]`).waitFor({ state: 'attached', timeout: 15_000 })
    await modelControl.selectOption(model)
  } else {
    await modelControl.fill(model)
  }

  // The card's own footer, not a shared `SettingsForm`: its button copy is this
  // plugin's dictionary (`save` → 保存), scoped to the config section so the
  // page's own actions (启用/卸载/…) cannot match.
  await config.getByRole('button', { name: '保存', exact: true }).click()

  await config.locator('.dsh-sug-pending').waitFor({ state: 'detached' })
  // The Plugins page is a global main panel: while a panel entry is selected it
  // owns the central area, the session Sidebar is not rendered, and no crumb
  // returns to the Conversation — the composer stays gone even in the list
  // view. Panel selection is transient state that a reload resets (dsh
  // 0.2.0-rc.2, "global main panels" note), and the stored key, workspace, and
  // just-saved suggestion model all live in the profile, so reload is the
  // platform-agnostic way back to the composer.
  await page.reload({ waitUntil: 'load' })

  // The preview notice is confirmed per browser process (its ack lives in the
  // host-only `ui-settings-general` namespace, so a page reload shows it again)
  // while the credential step does not — the key was stored through the
  // onboarding before the panel detour. Dismiss the notice idempotently: a
  // loopback browser that persisted the ack never mounts the dialog.
  const notice = page.getByRole('dialog', { name: '预览版说明' })
  if (await notice.count() > 0) {
    await notice.getByRole('button', { name: '继续' }).click()
    await notice.waitFor({ state: 'detached', timeout: 15_000 })
  }

  await composerEditor(page).waitFor({ timeout: 15_000 })
}
