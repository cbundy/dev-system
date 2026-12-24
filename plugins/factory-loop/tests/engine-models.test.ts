// The models come from the engine (host.ts EngineModels, #1408): each role's model is a setting checked in
// the engine's own words, with the engine's own defaults and ranking. Claude Code keeps its four names and
// the models it picked before.
import { describe, expect, test } from 'claude-code/testing'

import { CLAUDE_MODELS } from '../hooks/claude-models'
import { DEFAULT_CONFIG, loadConfig, loadConfigFor } from '../hooks/config'
import { configHelpText } from '../hooks/config-help'
import { checkSetting } from '../hooks/config-keys'
import type { EngineModels } from '../hooks/host'

const SIZES = ['x/small', 'x/mid', 'x/big']
const other = (over: Partial<EngineModels> = {}): EngineModels => ({
  defaults: { designerModel: 'x/big', builderModel: 'x/small', fixerModel: 'x/small', reviewerModel: 'x/big', triageModel: 'x/mid', intakeModel: 'x/small' },
  wrong: m => (SIZES.includes(m) ? null : 'a model of x'),
  isLarger: (a, b) => SIZES.indexOf(a) > SIZES.indexOf(b),
  fromLabel: m => (SIZES.includes(m) ? m : null),
  unchecked: null,
  ...over,
})

describe('Claude Code', () => {
  test('with no setting the roles are as before: three fixed models, and three the loop picks for each issue', () => {
    expect(loadConfig()).toMatchObject({
      problems: [],
      config: { designerModel: null, builderModel: null, fixerModel: null, reviewerModel: 'opus', triageModel: 'opus', intakeModel: 'haiku' },
    })
    expect(loadConfigFor(CLAUDE_MODELS, [])).toEqual(loadConfig())
    expect(loadConfig().config).toEqual(DEFAULT_CONFIG)
  })

  test('each role takes one of the four names; another is named and left out, and null only where the loop can pick', () => {
    const named = { designerModel: 'fable', builderModel: 'sonnet', fixerModel: 'haiku', reviewerModel: 'sonnet' }
    expect(loadConfig(named)).toMatchObject({ problems: [], config: named })
    expect(loadConfig({ builderModel: 'moonshotai/kimi-k3.1-pro' })).toMatchObject({
      problems: ['builderModel: "moonshotai/kimi-k3.1-pro" is not sonnet, opus, haiku or fable'],
      config: { builderModel: null },
    })
    // a later layer hands the choice back to the loop
    expect(loadConfig({ builderModel: 'opus' }, { builderModel: null })).toMatchObject({ problems: [], config: { builderModel: null } })
    expect(loadConfig({ reviewerModel: null }).problems).toEqual(['reviewerModel: null is not sonnet, opus, haiku or fable'])
    expect(loadConfig({ fixerModel: 3 }).problems).toEqual(['fixerModel: 3 is not sonnet, opus, haiku or fable'])
  })
})

describe('another engine', () => {
  test('its own defaults stand in, and its own words say what a wrong model is not', () => {
    expect(loadConfigFor(other(), [])).toMatchObject({ problems: [], config: other().defaults })
    expect(loadConfigFor(other(), [{ designerModel: 'opus', builderModel: 'x/mid' }])).toMatchObject({
      problems: ['designerModel: "opus" is not a model of x'],
      config: { designerModel: 'x/big', builderModel: 'x/mid' },
    })
    // it has a model for every role, so none may be left to the loop
    expect(loadConfigFor(other(), [{ builderModel: null }]).problems).toEqual(['builderModel: null is not a model of x'])
  })

  test('its ranking caps the intake model', () => {
    const capped = loadConfigFor(other(), [{ intakeModel: 'x/big' }])
    expect(capped.problems).toEqual(['intakeModel: x/big is larger than triageModel x/mid; x/mid used'])
    expect(capped.config.intakeModel).toBe('x/mid')
    expect(loadConfigFor(other(), [{ intakeModel: 'x/mid' }]).problems).toEqual([])
  })

  test('a default it does not offer is reported, and so is what it could not check; neither refuses another setting', () => {
    const models = other({ defaults: { ...other().defaults, fixerModel: 'x/gone' }, unchecked: 'the list could not be read' })
    expect(loadConfigFor(models, []).problems).toEqual(['fixerModel: its default x/gone is not a model of x', 'models: the list could not be read'])
    expect(checkSetting('maxLives', 2, models)).toMatchObject({ ok: true })
    expect(checkSetting('builderModel', 'x/mid', models)).toMatchObject({ ok: true })
    expect(checkSetting('builderModel', 'sonnet', models)).toEqual({ ok: false, error: 'builderModel: "sonnet" is not a model of x. Not changed.' })
  })

  test("the help gives the engine's own defaults", () => {
    const row = (text: string, key: string) => text.split('\n').find(l => l.startsWith(`  ${key} `)) ?? ''
    expect(row(configHelpText(other()), 'builderModel')).toContain('(default: x/small)')
    expect(row(configHelpText(), 'builderModel')).toContain('(default: none)')
  })
})
