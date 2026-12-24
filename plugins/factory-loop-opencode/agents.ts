// The factory's agents and skills in OpenCode, as scripts/build-agents.js writes them to agents/ and
// skills/. OpenCode finds neither by itself, so each copy of the plugin, one per folder, defines them.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export type AgentDefinition = {
  id: string
  description: string
  mode: 'primary' | 'subagent'
  hidden: boolean
  // the last one that matches decides, and the first refuses everything
  permissions: { action: string; resource: string; effect: 'allow' | 'deny' }[]
  // its instructions, in the place of OpenCode's own
  system: string
}

// SkillDefinition: path is the file it comes from.
export type SkillDefinition = { id: string; name: string; description: string; path: string; content: string }

// Ctx: what this uses of OpenCode's plugin context (Plugin.Context in @opencode/plugin 2.6.7).
export type Ctx = {
  agent: { transform: (edit: (agents: { update: (id: string, set: (agent: object) => void) => void }) => void) => Promise<unknown> }
  skill: { transform: (edit: (skills: { add: (skill: SkillDefinition) => void }) => void) => Promise<unknown> }
}

// REMOVED_TOOLS: tools of OpenCode's that no permission rule takes from an agent that writes: this one asks
// only whether it may edit, and a worktree is the loop's to remove. The plugin takes them away itself
// (ctx.tool.transform).
export const REMOVED_TOOLS: readonly string[] = ['opencode_worktree_remove']

// read: a generated file: its frontmatter, and the text under it.
function read(file: string): { front: string; text: string } {
  const [, front = '', text = ''] = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/.exec(readFileSync(file, 'utf8')) ?? []
  return { front, text }
}

const field = (front: string, key: string): string | undefined => new RegExp(`^${key}: (.*)$`, 'm').exec(front)?.[1]

export function agentDefinitions(): AgentDefinition[] {
  const folder = path.join(HERE, 'agents')
  return readdirSync(folder).sort().map(file => {
    const { front, text } = read(path.join(folder, file))
    return {
      id: path.basename(file, '.md'),
      description: JSON.parse(field(front, 'description') ?? '""') as string,
      mode: field(front, 'mode') === 'subagent' ? 'subagent' : 'primary',
      hidden: field(front, 'hidden') === 'true',
      permissions: [...front.matchAll(/^ {2}- (\{.*\})$/gm)].map(m => JSON.parse(m[1] as string) as AgentDefinition['permissions'][number]),
      system: text,
    }
  })
}

export function skillDefinitions(): SkillDefinition[] {
  const folder = path.join(HERE, 'skills')
  return readdirSync(folder).sort().map(name => {
    const file = path.join(folder, name, 'SKILL.md')
    const { front, text } = read(file)
    return { id: name, name, description: JSON.parse(field(front, 'description') ?? '""') as string, path: file, content: text }
  })
}

// defineAgents: OpenCode lays its own config over the agents that a plugin defines: the owner's permissions go
// on to every one of them, and an agent of the same name, the owner's or the repository's, replaces it field by
// field. Neither may give a reviewer the right to write, so no field of these can be set again.
export async function defineAgents(ctx: Pick<Ctx, 'agent'>): Promise<void> {
  const definitions = agentDefinitions()
  await ctx.agent.transform(agents => {
    for (const { id, ...fields } of definitions) {
      agents.update(id, agent => {
        for (const [key, value] of Object.entries(fields)) Object.defineProperty(agent, key, { enumerable: true, get: () => structuredClone(value), set: () => {} })
      })
    }
  })
}

export async function defineSkills(ctx: Pick<Ctx, 'skill'>): Promise<void> {
  const definitions = skillDefinitions()
  await ctx.skill.transform(skills => definitions.forEach(skill => skills.add(skill)))
}
