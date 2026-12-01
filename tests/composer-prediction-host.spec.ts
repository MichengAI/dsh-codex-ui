import { describe, expect, it } from 'vitest'
import {
  normalizeCandidates,
  boundSuggestion,
  buildPrompt,
  extractToolResultText,
} from '../src/composer-prediction.ts'

describe('composer-prediction: 生产候选清洗与规范化', () => {
  it('正确剔除列表符号、序号、引号并剥离前缀', () => {
    const raw = `
1. 请帮我检查代码缺陷
- 运行一下测试
* “查看当前 git 状态”
"hello world"
none
    `
    const candidates = normalizeCandidates(raw, 5, '')
    expect(candidates).toContain('请帮我检查代码缺陷')
    expect(candidates).toContain('运行一下测试')
    expect(candidates).toContain('查看当前 git 状态')
    expect(candidates).toContain('hello world')
    expect(candidates).not.toContain('none')
  })

  it('continue 模式下若模型复述了草稿前缀，准确剥离前缀', () => {
    const draft = '请帮我检查'
    const raw = '请帮我检查 dsh-pua 目录下的代码是否有问题'
    const candidates = normalizeCandidates(raw, 3, draft)
    expect(candidates[0]).toBe(' dsh-pua 目录下的代码是否有问题')
  })

  it('限制候选长度并保留边界', () => {
    const longText = 'a'.repeat(300)
    const bounded = boundSuggestion(longText)
    expect(bounded.length).toBeLessThanOrEqual(240)
  })
})

describe('composer-prediction: 宿主工具结果文本提取', () => {
  it('正确从标准 ToolResultBlock 的 content 数组中提取 text 块文本', () => {
    const toolResultBlock = {
      type: 'tool-result',
      toolCallId: 'call_1',
      content: [
        { type: 'text', text: 'Tests passed: 319' },
        { type: 'image', data: '...' },
      ],
      isError: false,
    }
    expect(extractToolResultText(toolResultBlock)).toBe('Tests passed: 319')
  })

  it('兼容 content 为字符串或对象直接包含 text/result 属性', () => {
    expect(extractToolResultText({ content: 'plain string content' })).toBe('plain string content')
    expect(extractToolResultText({ text: 'text property' })).toBe('text property')
    expect(extractToolResultText({ result: 'result property' })).toBe('result property')
    expect(extractToolResultText(null)).toBe('')
  })
})

describe('composer-prediction: 真实 buildPrompt 上下文组装', () => {
  it('正确将工具调用与工具失败结果（含正文）格式化注入 prompt', () => {
    const mockSession = {
      deriveMessages: () => [
        {
          role: 'user',
          content: [{ type: 'text', text: '请运行测试' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'tool-call', id: 'call_bash', name: 'bash', arguments: '{"cmd":"pnpm test"}' },
          ],
        },
        {
          role: 'user',
          source: { kind: 'tool' },
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_bash',
              content: [{ type: 'text', text: 'FAILED tests/foo.spec.ts' }],
              isError: true,
            },
          ],
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: '测试失败了，发现 1 个用例报错' }],
        },
      ],
    }

    const prompt = buildPrompt(
      mockSession,
      { maxMessages: 10, maxChars: 8000, maxToolNotes: 5 },
      'continue',
      '现在请帮我',
    )

    expect(prompt).not.toBeNull()
    // 断言工具活动中既包含 failed 状态，又包含提取出的真实失败文本
    expect(prompt).toContain('Recent tool activity (oldest first):')
    expect(prompt).toContain('- bash({"cmd":"pnpm test"}) -> failed result="FAILED tests/foo.spec.ts"')
    expect(prompt).toContain('Draft text ending at the caret:')
    expect(prompt).toContain('"现在请帮我"')
  })

  it('next 模式在末尾是 assistant 时正常组装提示词', () => {
    const mockSession = {
      deriveMessages: () => [
        { role: 'user', content: [{ type: 'text', text: '你好' }] },
        { role: 'assistant', content: [{ type: 'text', text: '你好！有什么可以帮你的？' }] },
      ],
    }

    const prompt = buildPrompt(
      mockSession,
      { maxMessages: 10, maxChars: 8000, maxToolNotes: 5 },
      'next',
      '',
    )

    expect(prompt).not.toBeNull()
    expect(prompt).toContain("Predict the user's next message.")
  })
})

const OPTIONS = { maxMessages: 10, maxChars: 8000, maxToolNotes: 5 }

/** Build a prompt for a session and return the decoded conversation tail. */
function conversationOf(messages: any[], options: any = OPTIONS, mode = 'next', draft = ''): { role: string; text: string }[] {
  const prompt = buildPrompt({ deriveMessages: () => messages }, options, mode, draft)
  expect(prompt).not.toBeNull()
  const lines = (prompt as string).split('\n')
  return JSON.parse(lines[lines.indexOf('Conversation tail (oldest first):') + 1])
}

const userText = (text: string, source?: any) => ({
  role: 'user',
  ...(source === undefined ? {} : { source }),
  content: [{ type: 'text', text }],
})
const assistantText = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }] })

describe('composer-prediction: 过滤内部注入的 user 消息', () => {
  const INTERNAL_KINDS = [
    'runtime-context',
    'skill-catalog',
    'agent-instructions',
    'time-context',
    'compact-checkpoint',
    'user-approval',
    'action-cards',
  ]

  it('只保留人类消息，内部上下文不进入预测 prompt', () => {
    const messages = [
      ...INTERNAL_KINDS.map(kind => userText(`INTERNAL-${kind}`, { kind })),
      userText('human without source'),
      userText('human with source', { kind: 'user' }),
      assistantText('assistant reply'),
    ]
    const tail = conversationOf(messages)
    expect(tail.map(item => item.text)).toEqual(['human without source', 'human with source', 'assistant reply'])
    expect(JSON.stringify(tail)).not.toContain('INTERNAL-')
  })

  it('source 为 null 的旧消息视为人类消息', () => {
    const tail = conversationOf([userText('legacy', null), assistantText('ok')])
    expect(tail.map(item => item.text)).toEqual(['legacy', 'ok'])
  })

  it('内部注入不挤占 maxMessages 窗口，也不破坏 next 的末尾 assistant 判定', () => {
    const messages: any[] = [userText('earliest human question', { kind: 'user' }), assistantText('answer one')]
    for (let index = 0; index < 30; index += 1) messages.push(userText(`noise-${index}`, { kind: 'runtime-context' }))
    const tail = conversationOf(messages, { ...OPTIONS, maxMessages: 2 })
    expect(tail.map(item => item.text)).toEqual(['earliest human question', 'answer one'])

    // 尾部仅有内部注入时，next 模式仍然以最后一条 assistant 回复为准。
    expect(buildPrompt({ deriveMessages: () => messages }, OPTIONS, 'next', '')).not.toBeNull()
    // 只有内部注入而没有人类对话时没有可预测内容。
    expect(buildPrompt({ deriveMessages: () => [userText('x', { kind: 'runtime-context' })] }, OPTIONS, 'next', '')).toBeNull()
  })

  it('工具结果消息仍作为工具活动而非对话消息处理', () => {
    const prompt = buildPrompt({
      deriveMessages: () => [
        userText('run it', { kind: 'user' }),
        { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }] },
        { role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'c1', content: [{ type: 'text', text: 'done' }] }] },
        assistantText('finished'),
      ],
    }, OPTIONS, 'next', '') as string
    expect(prompt).toContain('- bash({}) -> ok result="done"')
    const lines = prompt.split('\n')
    const tail = JSON.parse(lines[lines.indexOf('Conversation tail (oldest first):') + 1])
    expect(tail.map((item: any) => item.text)).toEqual(['run it', 'finished'])
  })
})

describe('composer-prediction: 提问卡片回复', () => {
  const reply = (payload: unknown, source: any = { kind: 'user-question-reply', outcome: 'answered' }) =>
    userText(typeof payload === 'string' ? payload : JSON.stringify(payload), source)

  const replyOf = (payload: unknown, source?: any) => {
    const tail = conversationOf([reply(payload, source), assistantText('thanks')])
    const text = tail[0].text
    expect(text.length).toBeLessThanOrEqual(1500)
    return JSON.parse(text)
  }

  it('answered 与缺省 outcome 保留，其余 outcome 过滤', () => {
    const payload = { kind: 'answer_to_pending_question', answers: [{ id: 'q1', selected: ['A'] }] }
    for (const source of [
      { kind: 'user-question-reply', outcome: 'answered' },
      { kind: 'user-question-reply' },
    ]) {
      const tail = conversationOf([reply(payload, source), assistantText('ok')])
      expect(tail).toHaveLength(2)
      expect(JSON.parse(tail[0].text).answers).toEqual([{ id: 'q1', selected: ['A'] }])
    }
    for (const outcome of ['dismissed', 'skipped', 'cancelled', 'timeout', null, 42]) {
      const tail = conversationOf([reply(payload, { kind: 'user-question-reply', outcome }), assistantText('ok')])
      expect(tail.map(item => item.text)).toEqual(['ok'])
    }
  })

  it('答案在前、问题标题缩短，长问题不会挤掉用户的选择', () => {
    const parsed = replyOf({
      kind: 'answer_to_pending_question',
      questions: [{ id: 'q1', question: 'Q'.repeat(5000), options: ['x'.repeat(2000)] }],
      answers: [{ id: 'q1', selected: ['Option A'], custom: 'my note' }],
    })
    expect(Object.keys(parsed)[0]).toBe('kind')
    expect(parsed.answers).toEqual([{ id: 'q1', selected: ['Option A'], custom: 'my note' }])
    expect(parsed.questions[0].question.length).toBeLessThanOrEqual(80)
  })

  it('无法识别的内容回退为原文本', () => {
    const notJson = conversationOf([reply('plain words'), assistantText('ok')])
    expect(notJson[0].text).toBe('plain words')
    const wrongKind = JSON.stringify({ kind: 'other', answers: [{ id: 'q' }] })
    expect(conversationOf([reply(wrongKind), assistantText('ok')])[0].text).toBe(wrongKind)
    const junk = JSON.stringify({ kind: 'answer_to_pending_question', answers: [null, 3, [], 'x'] })
    expect(conversationOf([reply(junk), assistantText('ok')])[0].text).toBe(junk)
  })

  it('answers 为空的长题目卡片仍产出合法 JSON，并附带裁剪后的 questions', () => {
    const parsed = replyOf({
      kind: 'answer_to_pending_question',
      questions: [{ id: 'q1', question: 'Q'.repeat(2000), options: ['x'.repeat(500)] }],
      answers: [],
    })
    expect(parsed.kind).toBe('answer_to_pending_question')
    expect(parsed.answers).toEqual([])
    expect(parsed.questions).toHaveLength(1)
    expect(parsed.questions[0].question.length).toBeLessThanOrEqual(80)

    const raw = conversationOf([
      reply({ kind: 'answer_to_pending_question', questions: [{ id: 'q', question: 'Q'.repeat(2000) }], answers: [] }),
      assistantText('ok'),
    ])[0].text
    expect(raw.length).toBeLessThanOrEqual(1450)

    // 没有 questions 时只保留基底。
    expect(replyOf({ kind: 'answer_to_pending_question', answers: [] })).toEqual({ kind: 'answer_to_pending_question', answers: [] })
  })

  it('大量超长题目不会撑破预算，且不会留下无效 JSON', () => {
    const questions = Array.from({ length: 200 }, (_, index) => ({ id: `q${index}`, question: 'Q'.repeat(2000) }))
    const text = conversationOf([
      reply({ kind: 'answer_to_pending_question', questions, answers: [] }),
      assistantText('ok'),
    ])[0].text
    expect(text.length).toBeLessThanOrEqual(1450)
    const parsed = JSON.parse(text)
    expect(parsed.questions.length).toBeGreaterThan(5)
  })

  it('selected 含对象或缺少 toString 时不抛错，仅转换原始类型', () => {
    const evil = '{"kind":"answer_to_pending_question","answers":[{"id":"q1","selected":[{"toString":null},{"a":1},["x"],null,"keep",7,true,""]}]}'
    const parsed = replyOf(evil)
    expect(parsed.answers).toEqual([{ id: 'q1', selected: ['keep', '7', 'true'] }])

    const idIsObject = replyOf({ kind: 'answer_to_pending_question', answers: [{ id: { toString: null }, custom: 'c' }] })
    expect(idIsObject.answers).toEqual([{ id: '', custom: 'c' }])
  })

  it('2,000 个选项仍产出合法 JSON，id 与首批选项保留在 1,500 字符内', () => {
    const selected = Array.from({ length: 2000 }, (_, index) => `option-${index}`)
    const parsed = replyOf({
      kind: 'answer_to_pending_question',
      questions: [{ id: 'topic', question: 'Pick' }],
      answers: [{ id: 'topic', selected, custom: 'because' }],
    })
    expect(parsed.answers).toHaveLength(1)
    expect(parsed.answers[0].id).toBe('topic')
    expect(parsed.answers[0].selected.length).toBeGreaterThan(20)
    expect(parsed.answers[0].selected.slice(0, 5)).toEqual(selected.slice(0, 5))
    expect(parsed.answers[0].custom).toBeTruthy()
  })

  it('单个超长 id 优先被缩短而不吞掉选择', () => {
    const parsed = replyOf({
      kind: 'answer_to_pending_question',
      answers: [{ id: 'i'.repeat(5000), selected: Array.from({ length: 500 }, (_, index) => `label-${index}`) }],
    })
    expect(parsed.answers[0].id.length).toBeLessThanOrEqual(24)
    expect(parsed.answers[0].selected.slice(0, 3)).toEqual(['label-0', 'label-1', 'label-2'])
  })

  it('16 道纯 custom 题全部保留 id 与核心答案', () => {
    const answers = Array.from({ length: 16 }, (_, index) => ({
      id: `question-with-a-rather-long-identifier-${index}`.padEnd(120, 'x'),
      custom: `${index}:`.padEnd(900, 'c'),
    }))
    const questions = answers.map((answer, index) => ({ id: answer.id, question: `Question ${index}`.padEnd(400, '?') }))
    const parsed = replyOf({ kind: 'answer_to_pending_question', questions, answers })
    expect(parsed.answers).toHaveLength(16)
    parsed.answers.forEach((answer: any, index: number) => {
      expect(answer.id.length).toBeGreaterThan(0)
      expect(typeof answer.custom).toBe('string')
      expect(answer.custom.startsWith(`${index}:`)).toBe(true)
      expect(answer.custom.length).toBeGreaterThan(10)
    })
  })

  it('多题时每题公平分配预算，后面的题不会被挤出', () => {
    const answers = Array.from({ length: 6 }, (_, index) => ({
      id: `q${index}`,
      selected: Array.from({ length: 80 }, (_, option) => `choice-${index}-${option}`),
    }))
    const parsed = replyOf({ kind: 'answer_to_pending_question', answers })
    expect(parsed.answers.map((answer: any) => answer.id)).toEqual(['q0', 'q1', 'q2', 'q3', 'q4', 'q5'])
    for (const answer of parsed.answers) expect(answer.selected.length).toBeGreaterThan(10)
  })

  it('短答案保持原样，不被预算算法改写', () => {
    const answers = [
      { id: 'a', selected: ['Yes'] },
      { id: 'b', custom: 'free text' },
      { id: 'c', selected: [], custom: '' },
    ]
    const parsed = replyOf({ kind: 'answer_to_pending_question', answers })
    expect(parsed.answers).toEqual(answers)
  })

  it('JSON 转义字符（引号、换行、代理对、控制符）按转义后长度计预算并保持合法 JSON', () => {
    const nasty = '"\\\n\t\u0001😀'.repeat(400)
    const parsed = replyOf({
      kind: 'answer_to_pending_question',
      answers: [
        { id: nasty, selected: [nasty, nasty, nasty], custom: nasty },
        { id: nasty, custom: nasty },
      ],
    })
    expect(parsed.answers).toHaveLength(2)
    expect(parsed.answers[1].custom.length).toBeGreaterThan(0)
  })

  it('超大量答案时确定性地保留前若干题并保持合法 JSON', () => {
    const answers = Array.from({ length: 500 }, (_, index) => ({ id: `q${index}`, custom: 'z'.repeat(300) }))
    const parsed = replyOf({ kind: 'answer_to_pending_question', answers })
    expect(parsed.answers.length).toBeGreaterThan(10)
    expect(parsed.answers[0].id).toBe('q0')
    for (const answer of parsed.answers) expect(answer.custom.length).toBeGreaterThan(0)
  })

  it('随机形状的回复始终产出 ≤ 1,500 字符的合法 JSON 且保留每个 id', () => {
    let seed = 20260424
    const random = (limit: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed % limit
    }
    const alphabet = '"\\ab😀\n中'
    const word = (length: number) => {
      let text = ''
      for (let index = 0; index < length; index += 1) text += alphabet[random(alphabet.length)] ?? 'x'
      return text
    }
    for (let round = 0; round < 120; round += 1) {
      const count = 1 + random(22)
      const answers = Array.from({ length: count }, (_, index) => ({
        id: `${index}-${word(random(120))}`,
        ...(random(3) === 0 ? {} : { selected: Array.from({ length: random(120) }, () => word(1 + random(60))) }),
        ...(random(2) === 0 ? { custom: word(random(500)) } : {}),
      }))
      const questions = Array.from({ length: random(16) }, (_, index) => ({ id: `q${index}`, question: word(random(240)) }))
      const parsed = replyOf({ kind: 'answer_to_pending_question', questions, answers })
      expect(parsed.answers.length).toBeGreaterThan(0)
      parsed.answers.forEach((answer: any, index: number) => {
        expect(answer.id.length).toBeGreaterThan(0)
        const original = answers[index]
        if (original.selected === undefined && original.custom !== undefined && original.custom !== '') {
          expect(answer.custom?.length ?? 0).toBeGreaterThan(0)
        }
      })
    }
  })
})
