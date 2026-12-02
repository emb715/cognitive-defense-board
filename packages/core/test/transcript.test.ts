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

  test('anything else is one user message', () => {
    const text = 'Just some notes about the work.\nModel: the new one.'
    const { format, messages } = parseTranscript(text)
    assert.equal(format, 'plain-text')
    assert.deepEqual(messages, [{ role: 'user', text }])
    assert.equal(parseTranscript('{not json').format, 'plain-text')
    assert.deepEqual(parseTranscript('   ').messages, [])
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
    assert.equal(result.warnings.length, 1)
    assert.match(result.warnings[0]!, /only the first/)
  })

  test('an empty transcript warns', async () => {
    const { records, warnings } = await transcriptAdapter.collect([{ id: 't5', text: '' }])
    assert.equal(records.length, 0)
    assert.equal(warnings.length, 1)
  })
})
