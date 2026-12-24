// What the factory asks of the engine it runs in, and what the engine tells it. The loop's code and
// the companion's name no engine: they take a Host, which their plugin's adapter builds
// (hooks/claude.ts for Claude Code), and answer the events in LoopEvents and CompanionEvents, which
// the adapter calls. A name that only one engine has (a tool, a hook, a variable it reads) is spelled
// in that engine's adapter alone. The calls keep the shape the loop first made them in, Claude
// Code's `$`.
//
// The companion (plugins/factory-loop-workspace) carries this file byte for byte, since a plugin
// cannot import from another plugin's folder: change the two together. Types alone: nothing here runs.

type Ms = number

export type Timer = { cancel: () => void }
export type AgentStatus = 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'

// --- the calls ------------------------------------------------------------------------------------

// SharedHost: the calls the loop and the companion both make. A call that fails rejects.
export type SharedHost = {
  clock: {
    // milliseconds since the epoch
    now: () => Promise<Ms>
    after: (ms: Ms, fn: () => void) => Timer
    every: (ms: Ms, fn: () => void) => Timer
  }
  env: {
    // a variable of the session's environment; undefined: not set. The Claude Code adapter answers
    // only the names it lists, and rejects any other
    get: (name: string) => Promise<string | undefined>
  }
  process: {
    // one command, no shell. It resolves once the command exits, whatever its code, and rejects when
    // it could not start (the message says ENOENT) or was still running at timeoutMs
    run: (argv: readonly string[], init?: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: Ms }) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  }
  fs: {
    // rejects when the file is not there
    read: (path: string) => Promise<string>
    // makes the file's folder when there is none
    write: (path: string, text: string) => Promise<void>
    list: (path: string) => Promise<{ name: string; kind: 'file' | 'dir' | 'other'; size: number }[]>
  }
  session: {
    id: () => Promise<string>
    // the folder the engine keeps its own settings in, with no doubled or trailing /; the loop's
    // folder is under it
    configDir: () => Promise<string>
    // what the session has used: the account's limits, its cost and the model's context window; the
    // last two only when the engine knows them. The cost is what every model call of the factory cost,
    // agents included, in dollars as the engine counts them. It only goes up, until a new process
    // starts it over; one that carries it on after a restart keeps the session's id (spend.ts)
    usage: () => Promise<{ rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]; cost?: { usd: number }; context?: { window: number } }>
  }
  state: {
    // values kept for the session, through a reload of the plugin, that other plugins may read:
    // `lastPass` (the loop's), `agents` (the companion's, one per agent id). undefined: none kept
    get: (key: string, id?: string) => Promise<unknown>
    set: (key: string, value: unknown, id?: string) => Promise<void>
  }
  plugin: {
    // the folder the plugin was loaded from
    root: string
  }
}

// Host: what the loop runs on.
export type Host = SharedHost & {
  engine: {
    // the engine, as the events name it: claude-code, opencode
    name: string
    // every token is paid for, so the dollar budget always holds; false: the budget holds when the
    // environment says so, and else the account's limits do
    isPaidPerToken: boolean
    // read every pass, so an engine that asks a server keeps its answer
    models: () => Promise<EngineModels>
  }
  fs: { exists: (path: string) => Promise<boolean> }
  store: {
    // the plugin's own JSON values, kept across sessions
    get: (key: string) => Promise<unknown>
    set: (key: string, value: unknown) => Promise<void>
    delete: (key: string) => Promise<void>
  }
  session: {
    rename: (title: string) => Promise<void>
    // the variables that tell a command which session started it, `id` being the session's; {} for
    // a session with no id
    env: (id: string) => Record<string, string>
    // a message to an agent, which starts a turn of its own when it has ended one. It resolves once
    // the message is queued
    send: (message: { to: { agentId: string }; text: string }) => Promise<{ isDelivered: true } | { isDelivered: false; reason: string }>
  }
  prompt: {
    // a turn of the main conversation. It resolves once that turn starts, which waits for the
    // session to be idle; drop: why the engine let the prompt go
    submit: (prompt: { text: string }) => Promise<{ drop?: string }>
    // the texts that were submitted and whose turn has not been told as started: a loop that was killed
    // cannot know. Absent: a prompt never outlives the loop that submitted it
    unstarted?: () => Promise<string[]>
  }
  // what the loop's texts call the engine's own things
  words: EngineWords
  agent: {
    list: () => Promise<{ id: string; type: string; status: AgentStatus }[]>
    // resolves once the agent started; its answer comes as its turnEnded. deny: why it did not start.
    // key: the loop's own name for this one start. answerFile: where its answer goes, for an engine whose own
    // tool records it (words.answer)
    spawn: (agent: { type: string; prompt: string; description: string; name?: string; model?: string; cwd?: string; key?: string; answerFile?: string }) => Promise<{ agentId?: string; deny?: string }>
    // the agent that was started under a key, for a loop that was killed before it wrote the id down.
    // Absent: an agent never outlives the loop that started it
    startedFor?: (key: string) => Promise<string | undefined>
    stop: (agentId: string) => Promise<{ stopped: boolean; error?: string }>
  }
  spent: {
    // Tokens and dollars, as far as the engine knows them. None of these reject: what is not known is
    // null, and `problem` says why. `at` is the session of the main conversation, and `via` the loop's
    // own way to run a command and read a file, which puts them on the pass's list: for an engine that
    // keeps its counts on disk
    //
    // what an agent the loop started used, with every agent under it; `at`: the session it was started in
    byAgent: (agentId: string, at: SessionAt, via: Via) => Promise<TokenReading>
    // what the main conversation used since the last call; the first counts from `since`
    sinceLast: (at: SessionAt, time: { since: Ms; now: Ms }, via: Pick<Via, 'run'>) => Promise<TokenReading>
    // what the main conversation used from one time to another; the cost alone may be known
    between: (at: SessionAt, time: { from: Ms; to: Ms }, via: Pick<Via, 'run'>) => Promise<TokenReading>
  }
  tool: {
    // a tool of the loop's own for the model; its calls come as toolCalled
    register: (tool: ToolSpec) => Promise<void>
    // what the model calls the loop's tool `name`, for a text that names it
    nameOf: (name: string) => string
  }
  command: {
    // a slash command for the person; its runs come as commandRun
    register: (command: CommandSpec) => Promise<void>
  }
}

// ModelSetting: the settings that name a role's model.
export type ModelSetting = 'designerModel' | 'builderModel' | 'fixerModel' | 'reviewerModel' | 'triageModel' | 'intakeModel'

// EngineModels: the models an engine runs agents on. The settings are checked against it (config.ts).
export type EngineModels = {
  // each role's model when no setting names one. null: the loop picks for each issue, with the route
  // scripts, the issue's label and the agent's own file
  defaults: Readonly<Record<ModelSetting, string | null>>
  // what `model` is not, in words that end "<model> is not ..."; null: the engine can run it
  wrong: (model: string) => string | null
  // the engine's own ranking: `a` is a larger model than `b`
  isLarger: (a: string, b: string) => boolean
  // the model an issue's `model:` label asks for; null: none that the engine takes
  fromLabel: (text: string) => string | null
  // what about the models could not be checked, for the settings' problems; null: nothing
  unchecked: string | null
}

// SessionAt: a session, and the folder it was started in.
export type SessionAt = { session: string; cwd: string }

export type Via = {
  run: (argv: string[], init: { timeoutMs: Ms }) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  // null when the file is not there
  readFile: (path: string) => Promise<string | null>
}

// TokenFields: what was used, by the names the events give it; null: not known. model: the one that
// did most of the work. cost_usd: at the prices the engine counts with.
export type TokenFields = {
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_creation_tokens: number | null
  model: string | null
  cost_usd: number | null
}

export type TokenReading = { fields: TokenFields; problem: string | null }

// CompanionHost: what the companion runs on.
export type CompanionHost = SharedHost & {
  fs: {
    // realPath: where the path leads with every link followed
    stat: (path: string, options: { resolve: true }) => Promise<{ kind: 'file' | 'dir' | 'other'; realPath?: string }>
  }
  agent: {
    // lets an agent started from now on go this long without progress before the engine ends it;
    // it never lowers what stands
    allowStall: (ms: Ms) => Promise<void>
    // an agent that was at work when the engine was killed comes back to it afterwards, and ends its turn
    // again: its stop gate then runs of itself, and the companion runs none that was cut (recover.ts).
    // Absent: an agent ends with the engine
    comesBack?: true
  }
}

export type ToolSpec = {
  name: string
  description: string
  // a JSON schema
  inputSchema: Record<string, unknown>
  // the model sees the name alone until it asks for the schema
  isDeferred?: boolean
}

export type CommandSpec = {
  name: string
  description: string
  argumentHint?: string
  // it runs at once, also while a turn does
  immediate?: true
}

// EngineWords: what the loop writes where a text names a thing of the engine's own, or says how the engine
// has it done. Its prompts, wakes and messages take them from here; the agents and the skills are made with
// the same ones (scripts/build-agents.js).
export type EngineWords = {
  // the skill that says how to answer a wake, by the name the model asks for it
  judge: string
  // the tool that runs a command, and the one that starts a sub-agent
  shell: string
  subagents: string
  // what of the engine itself an agent could start by accident, and never may
  sessions: string
  // what the engine says when it refuses an agent or a prompt because the owner stopped the main
  // conversation, and nobody has typed there since (session-hold.ts)
  stopped: string
  // how an agent waits for a sub-agent of its own: a sentence
  waiting: string
  // what an agent runs in the foreground, and the way to the background that it leaves alone
  foreground: string
  background: string
  // a second temp folder that an agent would write to by itself, as ` and not in <folder>`; '' for none
  otherScratch: string
  // the companion by name, and what the owner does when it did not load; absent: enables that plugin
  // (v2/workspace.ts)
  companion: string
  loadCompanion?: string
  answer: {
    // what records an agent's answer: `the answer script`
    by: string
    // the same, as a message tells an agent to use it
    at: (place: AnswerPlace) => string
    // how to record an answer like `json`, as the lines after `When you have decided, `, and what comes next
    how: (place: AnswerPlace, json: string) => string[]
    then: string
    // how to record a design brief, for which a draft may be written to `draft`
    brief: (place: AnswerPlace, draft: string) => string[]
    // the same for other long texts, as `, with ...`; '' when nothing is special about them
    longTexts: string
  }
}

// AnswerPlace: the answer script and the file that this one answer goes to, both absolute paths. An engine
// that takes answers another way needs neither.
export type AnswerPlace = { bin: string; file: string }

// --- the events -----------------------------------------------------------------------------------

// The adapter hands each event a Host that is good for as long as the plugin stays loaded, and
// decides what the engine does when a handler throws or takes too long.

// LoopEvents: what the loop does when something happens in its session.
export type LoopEvents = {
  // the plugin was loaded, with the options its person set
  loaded: (options: Readonly<Record<string, unknown>>) => void
  // isInteractive: a person can reach the session
  sessionStarted: ($: Host, e: { cwd: string; isInteractive: boolean }) => Promise<void>
  // something was added to the conversation: the first sign of life for a plugin that was loaded into a
  // session already running, which gets no sessionStarted
  sessionActive: ($: Host) => void
  sessionEnding: ($: Host, e: { sessionId: string }) => Promise<void>
  // a turn of the main conversation or of any agent
  turnStarted: ($: Host, e: { turnId: string; text: string }) => Promise<void>
  // agentId: whose turn it was; absent for the main conversation's. endId: names this one end, for an
  // engine that tells of it again when it was killed before it could note the first time; absent: an
  // end is told once
  turnEnded: ($: Host, e: TurnEnded) => Promise<void>
  // the person ran the loop's command: args is what follows its name, and the text its answer
  commandRun: ($: Host, args: string) => Promise<{ text: string }>
  // the model called one of the loop's tools, by the name it was registered under; ok false: refused, the
  // text saying why. agentId: the agent that called it; absent for the main conversation. isLoading: refused
  // only because the loop has just started and has not read what it knows; the same call can be made again
  toolCalled: ($: Host, e: { tool: string; input: Record<string, unknown>; agentId?: string }) => Promise<{ ok: boolean; text: string; isLoading?: true }>
}

export type TurnEnded = { turnId: string; answer: string; reason: 'answer' | 'aborted' | 'refusal' | 'error'; agentId?: string; endId?: string }

// CompanionEvents: what the companion does around the agents the loop starts. Each answer is null
// when it has nothing to say, and the engine goes on as it would without it.
export type CompanionEvents = {
  sessionStarted: ($: CompanionHost) => Promise<void>
  // as the loop's
  sessionActive: ($: CompanionHost) => void
  // an agent is about to start: deny refuses it, cwd is the folder it starts in, and started is
  // called with its id once it runs
  agentStarting: ($: CompanionHost, e: AgentStarting) => Promise<{ deny: string } | { cwd?: string; started: (agentId: string) => Promise<void> } | null>
  // where a running agent's transcript is kept
  agentTranscript: ($: CompanionHost, e: { agentId: string; path: string }) => Promise<void>
  // an agent is about to call a tool: deny refuses the call, and the other two replace the call's own
  toolCalling: ($: CompanionHost, e: ToolCall) => Promise<{ deny: string } | { command?: string; timeoutMs?: Ms } | null>
  // the engine would ask a person whether this call may run; the reason to refuse it instead
  permissionAsked: ($: CompanionHost, e: ToolCall, why: { reason?: unknown; rule?: unknown; decider?: unknown }) => Promise<{ deny: string } | null>
  // an agent waits on a question only a person can answer
  permissionWaiting: ($: CompanionHost, e: { agentId: string; message: string }) => Promise<void>
  // an agent is about to end its turn: block sends it back to work with that text. isCut: the engine
  // stopped waiting for the answer
  agentStopping: ($: CompanionHost, e: { agentId: string; isCut: () => boolean }) => Promise<{ block: string } | null>
  // agentStopping failed or was cut short, so the agent ends its turn
  agentStopFailed: ($: CompanionHost, e: { agentId: string; error: unknown }) => Promise<void>
}

// parentAgentId: the agent that starts it; absent when the loop or the main conversation does
export type AgentStarting = { type: string; prompt: string; name?: string; parentAgentId?: string }

// ToolCall: a tool call, in words no engine owns. The adapter reads them from its engine's tools.
export type ToolCall = {
  // the tool as the engine names it and the call's own arguments, for a message or a log line
  tool: string
  input: unknown
  // absent for the main conversation's calls
  agentId?: string
  // write: it changes the files in `paths`, spelled as the call spells them; command: it runs
  // `command` in a shell; agent: it starts an agent
  kind: 'write' | 'command' | 'agent' | 'other'
  paths: string[]
  command?: string
  timeoutMs?: Ms
  isBackground: boolean
  // agent: how the call asks to be kept apart (a worktree, a remote machine)
  isolation?: unknown
}
