// The types of record-answer.mjs, for the TypeScript that uses it.
export class Refused extends Error {
  problems: string[]
  constructor(problems: string[])
}
export function recordAnswer(answer: { to: string; raw: string; config: string; env?: Record<string, string | undefined> }): Promise<{ recorded: string; notes: string[] }>
