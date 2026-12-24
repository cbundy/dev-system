// The one step the factory's OpenCode plugin takes for openrouter-settings.ts: each pinned model gets its own OpenRouter settings. See ../../README.md.
import { Plugin } from "@opencode/plugin"
export default Plugin.define({ id: "openrouter-settings-probe", async setup(ctx) {
  const { pinModels } = await import(`${(ctx.options as any).repo}/plugins/factory-loop-opencode/openrouter.ts`)
  await ctx.model.transform(pinModels)
} })
