// The model, for the container test of the factory on OpenCode (05-opencode.sh), on 127.0.0.1:4999, in the form that
// OpenCode's package for such services speaks. Asked to show the environment it runs `env`; to all else it says "ok".
import { createServer } from 'node:http'

const textOf = content => (typeof content === 'string' ? content : (content ?? []).map(p => p.text ?? '').join('\n'))

createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const { messages, tools = [] } = JSON.parse(body)
  const last = messages.at(-1)
  const isAsked = last.role === 'user' && textOf(last.content).includes('Show the environment.') && tools.length > 0
  const delta = isAsked
    ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'env' }) } }] }
    : { role: 'assistant', content: 'ok' }
  const chunk = c => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'default', ...c })}\n\n`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(
    chunk({ choices: [{ index: 0, delta, finish_reason: null }] }) +
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: isAsked ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) +
      'data: [DONE]\n\n',
  )
}).listen(4999, '127.0.0.1')
