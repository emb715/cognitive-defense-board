import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseTranscript, transcriptAdapter } from '../src/evidence/transcript.ts'
import { EVIDENCE_LIMITS } from '../src/evidence/types.ts'

describe('transcripts: formats', () => {
  test('a Claude.ai export with one conversation', () => {
    const exported = {
      uuid: 'c1',
      name: 'Planning',
      chat_messages: [
        { sender: 'human', text: 'How should we shard the board?', created_at: '2026-11-01T10:00:00Z' },
        { sender: 'assistant', text: '', content: [{ type: 'text', text: 'By board id.' }, { type: 'tool_use', name: 'x' }], created_at: '2026-11-01T10:00:05Z' }
      ]
    }
    const { format, messages } = parseTranscript(JSON.stringify(exported))
    assert.equal(format, 'claude-ai-export')
    assert.deepEqual(messages, [
      { role: 'user', text: 'How should we shard the board?', at: '2026-11-01T10:00:00Z' },
      { role: 'assistant', text: 'By board id.', at: '2026-11-01T10:00:05Z' }
    ])
  })

  test('a Claude.ai export with several conversations names each one', () => {
    const exported = [
      { name: 'First', created_at: '2026-11-01T09:00:00Z', chat_messages: [{ sender: 'human', text: 'one', created_at: '2026-11-01T09:00:01Z' }] },
      { name: 'Second', chat_messages: [{ sender: 'assistant', text: 'two', created_at: '2026-11-02T09:00:00Z' }] }
    ]
    const { messages } = parseTranscript(JSON.stringify(exported))
    assert.deepEqual(messages.map(m => [m.role, m.text]), [
      ['system', 'Conversation: First'],
      ['user', 'one'],
      ['system', 'Conversation: Second'],
      ['assistant', 'two']
    ])
    assert.equal(messages[0]!.at, '2026-11-01T09:00:00Z')
    assert.equal(messages[2]!.at, '2026-11-02T09:00:00Z')
  })

  test('generic JSON messages, as an array or under messages', () => {
    const list = [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
      { role: 'tool', content: 'result' }
    ]
    const a = parseTranscript(JSON.stringify(list))
    assert.equal(a.format, 'json-messages')
    assert.deepEqual(a.messages.map(m => m.role), ['system', 'user', 'assistant', 'tool'])
    assert.equal(a.messages[2]!.text, 'Hello')
    const b = parseTranscript(JSON.stringify({ messages: [{ role: 'human', content: 'x' }, { role: 'model', content: 'y' }] }))
    assert.deepEqual(b.messages.map(m => m.role), ['user', 'assistant'])
  })

  test('Claude Code JSONL pasted in', () => {
    const lines = [
      { type: 'queue-operation', operation: 'enqueue' },
      { type: 'user', uuid: 'u1', timestamp: '2026-11-03T08:00:00Z', message: { role: 'user', content: '<system-reminder>noise</system-reminder>Refactor the store' } },
      { type: 'user', uuid: 'u2', isMeta: true, timestamp: '2026-11-03T08:00:01Z', message: { role: 'user', content: 'meta' } },
      { type: 'assistant', uuid: 'a1', timestamp: '2026-11-03T08:00:02Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'On it.' }, { type: 'tool_use', id: 't', name: 'Read', input: {} }] } },
      { type: 'user', uuid: 'u3', timestamp: '2026-11-03T08:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'file' }] } }
    ]
    const { format, messages } = parseTranscript(lines.map(l => JSON.stringify(l)).join('\n') + '\n{"type":"user", trunc')
    assert.equal(format, 'claude-code-jsonl')
    assert.deepEqual(messages, [
      { role: 'user', text: 'Refactor the store', at: '2026-11-03T08:00:00Z' },
      { role: 'assistant', text: 'On it.', at: '2026-11-03T08:00:02Z' }
    ])
  })

  test('labelled text with plain, bold and heading labels', () => {
    const text = [
      'Exported from my notes',
      '',
      'Human: What is the plan?',
      'It has two lines.',
      '**Claude:** Ship the store first.',
      '**You**: and then?',
      '## Assistant',
      'Then the board.',
      '### Me',
      'Thanks',
      'ChatGPT: welcome',
      'Model: done',
      'AI: ok',
      'User: bye'
    ].join('\n')
    const { format, messages } = parseTranscript(text)
    assert.equal(format, 'labelled-text')
    assert.deepEqual(messages, [
      { role: 'system', text: 'Exported from my notes' },
      { role: 'user', text: 'What is the plan?\nIt has two lines.' },
      { role: 'assistant', text: 'Ship the store first.' },
      { role: 'user', text: 'and then?' },
      { role: 'assistant', text: 'Then the board.' },
      { role: 'user', text: 'Thanks' },
      { role: 'assistant', text: 'welcome' },
      { role: 'assistant', text: 'done' },
      { role: 'assistant', text: 'ok' },
      { role: 'user', text: 'bye' }
    ])
  })

  test('a blank preamble is dropped', () => {
    const { messages } = parseTranscript('\n\n   \nUser: hi\nAssistant: hello')
    assert.deepEqual(messages.map(m => m.role), ['user', 'assistant'])
  })

  test('anything else is one message whose speaker is unknown', () => {
    const text = 'Just some notes about the work.\nModel: the new one.'
    const { format, messages } = parseTranscript(text)
    assert.equal(format, 'plain-text')
    assert.deepEqual(messages, [{ role: 'unknown', text }])
    assert.equal(parseTranscript('{not json').format, 'plain-text')
    assert.deepEqual(parseTranscript('   ').messages, [])
  })
})

describe('transcripts: Claude.ai export details', () => {
  test('text blocks win over a placeholder in text, and text is the fallback', () => {
    const exported = {
      name: 'C',
      chat_messages: [
        { sender: 'assistant', text: 'This block is not supported on your current device yet.', content: [{ type: 'text', text: 'Real answer.' }] },
        { sender: 'human', text: 'Only text here', content: [{ type: 'tool_use', name: 'x' }] }
      ]
    }
    const { messages } = parseTranscript(JSON.stringify(exported))
    assert.deepEqual(messages.map(m => [m.role, m.text]), [
      ['assistant', 'Real answer.'],
      ['user', 'Only text here']
    ])
  })

  test('attachments are appended as their own paragraphs', () => {
    const exported = {
      name: 'C',
      chat_messages: [{
        sender: 'human',
        text: 'See the notes.',
        attachments: [{ file_name: 'notes.md', extracted_content: 'Ship the store.' }, { file_name: 'empty.txt', extracted_content: '' }]
      }]
    }
    const { messages } = parseTranscript(JSON.stringify(exported))
    assert.deepEqual(messages, [{ role: 'user', text: 'See the notes.\n\nAttachment notes.md:\nShip the store.', at: undefined }])
  })

  test('conversations with no messages are skipped entirely', () => {
    const exported = [
      { name: '', chat_messages: [] },
      { name: 'Kept', chat_messages: [{ sender: 'human', text: 'hi' }] },
      { chat_messages: [] }
    ]
    const { messages } = parseTranscript(JSON.stringify(exported))
    assert.deepEqual(messages.map(m => [m.role, m.text]), [
      ['system', 'Conversation: Kept'],
      ['user', 'hi']
    ])
  })
})

/** A synthetic ChatGPT conversation: root -> system -> user -> (edited branch | user edit) -> assistant. */
function chatGptConversation(title: string, base: number) {
  const msg = (role: string, parts: unknown[], extra: Record<string, unknown> = {}) => ({
    author: { role },
    content: { content_type: 'text', parts },
    create_time: base,
    ...extra
  })
  return {
    title,
    create_time: base,
    current_node: 'a2',
    mapping: {
      root: { id: 'root', parent: null, children: ['sys'], message: null },
      sys: { id: 'sys', parent: 'root', children: ['ctx'], message: msg('system', ['You are helpful.']) },
      ctx: { id: 'ctx', parent: 'sys', children: ['u1'], message: msg('user', ['hidden profile'], { metadata: { is_visually_hidden_from_conversation: true } }) },
      u1: { id: 'u1', parent: 'ctx', children: ['a1'], message: msg('user', ['How do we shard?', { asset_pointer: 'img' }]) },
      a1: { id: 'a1', parent: 'u1', children: ['u2old', 'u2'], message: { ...msg('assistant', ['By board id.']), create_time: null } },
      u2old: { id: 'u2old', parent: 'a1', children: ['a2old'], message: msg('user', ['First draft of my question']) },
      a2old: { id: 'a2old', parent: 'u2old', children: [], message: msg('assistant', ['Answer to the draft']) },
      u2: { id: 'u2', parent: 'a1', children: ['t1'], message: msg('user', ['Edited question']) },
      t1: { id: 't1', parent: 'u2', children: ['empty'], message: msg('tool', ['search results']) },
      empty: { id: 'empty', parent: 't1', children: ['a2'], message: msg('assistant', ['', '  ']) },
      a2: { id: 'a2', parent: 'empty', children: [], message: msg('assistant', ['Part one', 'part two']) }
    }
  }
}

describe('transcripts: ChatGPT export', () => {
  test('follows the current path only, so an edited branch is excluded', () => {
    const { format, messages } = parseTranscript(JSON.stringify([chatGptConversation('Sharding', 1_700_000_000)]))
    assert.equal(format, 'chatgpt-export')
    const at = new Date(1_700_000_000 * 1000).toISOString()
    assert.deepEqual(messages, [
      { role: 'user', text: 'How do we shard?', at },
      { role: 'assistant', text: 'By board id.', at: undefined },
      { role: 'user', text: 'Edited question', at },
      { role: 'tool', text: 'search results', at },
      { role: 'assistant', text: 'Part one\npart two', at }
    ])
    const texts = messages.map(m => m.text).join(' ')
    assert.ok(!texts.includes('First draft'))
    assert.ok(!texts.includes('Answer to the draft'))
    assert.ok(!texts.includes('You are helpful'))
    assert.ok(!texts.includes('hidden profile'))
  })

  test('a single conversation object works too', () => {
    const { format, messages } = parseTranscript(JSON.stringify(chatGptConversation('One', 1_700_000_000)))
    assert.equal(format, 'chatgpt-export')
    assert.equal(messages[0]!.role, 'user')
    assert.ok(!messages.some(m => m.role === 'system'))
  })

  test('several conversations are kept in order, each named by its title', () => {
    const { messages } = parseTranscript(JSON.stringify([chatGptConversation('First', 1_700_000_000), chatGptConversation('Second', 1_700_100_000)]))
    const heads = messages.filter(m => m.role === 'system')
    assert.deepEqual(heads.map(m => m.text), ['Conversation: First', 'Conversation: Second'])
    assert.equal(heads[1]!.at, new Date(1_700_100_000 * 1000).toISOString())
    assert.equal(messages.length, 12)
    assert.equal(messages.indexOf(heads[1]!), 6)
  })
})

describe('transcripts: web and terminal copies', () => {
  test('"You said:" / "ChatGPT said:" / "Claude said:" headers start messages', () => {
    const text = [
      'You said:',
      'How do we shard?',
      'ChatGPT said: By board id.',
      'It scales.',
      'User said: and Claude?',
      'Claude said:',
      'Same answer.'
    ].join('\n')
    const { messages } = parseTranscript(text)
    assert.deepEqual(messages, [
      { role: 'user', text: 'How do we shard?' },
      { role: 'assistant', text: 'By board id.\nIt scales.' },
      { role: 'user', text: 'and Claude?' },
      { role: 'assistant', text: 'Same answer.' }
    ])
  })

  test('a Claude Code terminal paste: prompts, replies, tool output, no UI chrome', () => {
    const text = [
      '╭───────────────────────────────────────╮',
      '│ ✻ Welcome to Claude Code!             │',
      '│                                       │',
      '│   cwd: /work/board                    │',
      '╰───────────────────────────────────────╯',
      '✻ Welcome to Claude Code',
      '',
      '> Refactor the store',
      '  and keep the API',
      '',
      '⏺ I will read it first.',
      '',
      '⏺ Read(src/store.ts)',
      '  ⎿  Read 120 lines',
      '     second line',
      '  ⎿   ',
      '',
      '⏺ Done. The store now:',
      '  - keeps the API',
      '    - nested',
      '',
      '> thanks'
    ].join('\n')
    const { format, messages } = parseTranscript(text)
    assert.equal(format, 'claude-code-terminal')
    assert.deepEqual(messages, [
      { role: 'user', text: 'Refactor the store\nand keep the API' },
      { role: 'assistant', text: 'I will read it first.' },
      { role: 'assistant', text: 'Read(src/store.ts)' },
      { role: 'tool', text: 'Read 120 lines\nsecond line' },
      { role: 'assistant', text: 'Done. The store now:\n- keeps the API\n  - nested' },
      { role: 'user', text: 'thanks' }
    ])
  })

  test('a Markdown quote without replies is not a terminal paste', () => {
    assert.equal(parseTranscript('> a quote\nmore prose').format, 'plain-text')
  })
})

describe('transcripts: adapter', () => {
  test('one record per message, ordered by importedAt + index without stated times', async () => {
    const { records, warnings } = await transcriptAdapter.collect([{ id: 't1', name: 'Pairing', text: 'User: first\nAssistant: second\nthird line', importedAt: 1_000_000 }])
    assert.deepEqual(warnings, [])
    assert.deepEqual(records.map(r => r.id), ['tx:t1:0', 'tx:t1:1'])
    assert.deepEqual(records.map(r => r.at), [1_000_000, 1_000_001])
    const second = records[1]!
    assert.equal(second.source, 'transcript')
    assert.equal(second.kind, 'session_message')
    assert.equal(second.title, 'second third line')
    assert.equal(second.text, 'second\nthird line')
    assert.deepEqual(second.ref, { kind: 'session', source: 'transcript', sessionId: 't1', at: new Date(1_000_001).toISOString(), index: 1 })
    assert.deepEqual(second.meta, { role: 'assistant', format: 'labelled-text', transcript: 'Pairing' })
  })

  test('stated times win', async () => {
    const text = JSON.stringify([{ role: 'user', content: 'a', created_at: '2026-11-01T10:00:00Z' }, { role: 'assistant', content: 'b' }])
    const { records } = await transcriptAdapter.collect([{ id: 't2', text, importedAt: 5 }])
    assert.equal(records[0]!.at, Date.parse('2026-11-01T10:00:00Z'))
    assert.equal(records[1]!.at, 6)
  })

  test('caps input, text and titles', async () => {
    const long = 'word '.repeat(2000)
    const { records } = await transcriptAdapter.collect([{ id: 't3', text: `User: ${long}`, importedAt: 0 }])
    assert.ok(records[0]!.text.length <= EVIDENCE_LIMITS.text)
    assert.ok(records[0]!.title.length <= 120)
    assert.ok(!records[0]!.title.includes('\n'))

    const huge = 'x'.repeat(EVIDENCE_LIMITS.transcriptChars + 10)
    const result = await transcriptAdapter.collect([{ id: 't4', text: huge, importedAt: 0 }])
    assert.equal(result.records.length, 1)
    assert.equal(result.warnings.length, 2)
    assert.match(result.warnings[0]!, /only the first/)
    assert.match(result.warnings[1]!, /Could not tell who said what/)
  })

  test('unlabelled text is kept but marked as not attributed', async () => {
    const { records, warnings } = await transcriptAdapter.collect([{ id: 't6', name: 'Web copy', text: 'What is the plan?\nShip the store first.', importedAt: 0 }])
    assert.equal(records.length, 1)
    assert.deepEqual(records[0]!.meta, { role: 'unknown', format: 'plain-text', transcript: 'Web copy', speaker: 'unknown' })
    assert.notEqual(records[0]!.meta.role, 'user')
    assert.deepEqual(warnings, ['Could not tell who said what in Web copy; its text is kept but not attributed'])
  })

  test('an empty transcript warns', async () => {
    const { records, warnings } = await transcriptAdapter.collect([{ id: 't5', text: '' }])
    assert.equal(records.length, 0)
    assert.equal(warnings.length, 1)
  })
})
