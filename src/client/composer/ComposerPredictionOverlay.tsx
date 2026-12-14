/**
 * Browser half of composer predictions (移植自 dsh-composer-predictions 1.2.8)
 * 具备经真机验证的局部坐标测量、ResizeObserver / selectionchange 监听、流式 SSE 消费器与 Tab/Alt 按键拦截
 */
import React from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../../business-api.ts'
import { isNoPrediction, isPredictionPromptEcho, PREDICTION_CUES, predictionLineIdentity, type PredictionMode } from '../../composer-prediction-format.ts'
import { getPredictionRoute } from './prediction-route-state.ts'

const h = React.createElement

const ENDPOINT = CODEX_UI_API_ENDPOINTS.composerPredictionStream

/** Wait for the settled UI before asking, so a fresh turn is fully committed. */
const SETTLE_MS = 600
/** Wait for a typing pause before asking for a continuation. */
const TYPE_PAUSE_MS = 500
/** A continuation needs enough text to continue from. */
const CONTINUE_MIN_CHARS = 3
/** The Host bounds the draft too; this keeps the request body small. */
const MAX_DRAFT_CHARS = 4_000
/** Ignore the first characters of a streaming answer to avoid flicker. */
const STREAM_MIN_CHARS = 3

/** Editor text insets from the resident composer styles. */
const EDITOR_INSET_TOP = 4
const EDITOR_INSET_LEFT = 14
const EDITOR_INSET_RIGHT = 8
/** The editable scroll container's right margin, outside the text column. */
const EDITOR_SCROLL_MARGIN = 4
const FALLBACK_LINE_HEIGHT = 24

const NO_GHOST = { mode: 'next', items: [] as string[], index: 0, stream: '', active: false }

    const NEXT_GHOST_STYLE = {
      position: 'absolute',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      boxSizing: 'border-box',
      fontFamily: 'inherit',
      fontSize: 'inherit',
      lineHeight: 'inherit',
      color: 'var(--dsw-alias-label-caption)',
      // 原生 placeholder 已由 PREDICTION_PLACEHOLDER_HIDE_CSS 隐藏，幽灵层无需实色底；
      // 实色背景会盖住闪烁的插入光标，让输入框看起来像失焦。
      background: 'transparent',
      // 与插入光标保留间距，提示文字不与光标重叠；统一拆写内边距避免 React 混用简写导致重渲染丢失。
      // 右侧 6px 与 box.right（最小 8px）合计 14px，与输入区左侧 14px 保持对称，避免 Tab 键帽贴边。
      paddingTop: '0px',
      paddingRight: '6px',
      paddingBottom: '0px',
      paddingLeft: '2px',
      overflow: 'hidden',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
      userSelect: 'none',
      // Issue #108: 宿主 composer 卡内层绘制同级背景 (z-index: 2)，
      // 幽灵层必须提升至 zIndex: 8 才能正常浮现在输入框上层，避免被卡内层背景覆盖遮挡。
      zIndex: 8,
    }

    /** The continuation ghost hugs its text and sits where the caret is. */
    const CONTINUE_GHOST_STYLE = {
      ...NEXT_GHOST_STYLE,
      gap: '6px',
      paddingTop: '0px',
      paddingRight: '4px',
      paddingBottom: '0px',
      paddingLeft: '3px',
      borderRadius: '4px',
      // 行内光标续写层级高于整句预测 (zIndex: 9 > 8)
      zIndex: 9,
    }

    const TEXT_STYLE = {
      flex: '1 1 auto',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      opacity: 0.9,
    }

    const CONTINUE_TEXT_STYLE = {
      ...TEXT_STYLE,
      flex: '0 1 auto',
    }

    const KEYCAP_STYLE = {
      flex: 'none',
      // 显式继承宿主 UI 字体，避免浏览器对 <kbd> 默认回退到 monospace 等宽字体。
      fontFamily: 'inherit',
      fontWeight: 400,
      letterSpacing: '0',
      fontSize: '11px',
      lineHeight: '16px',
      padding: '0 6px',
      borderRadius: '4px',
      border: '1px solid var(--dsw-alias-border-l2)',
      color: 'var(--dsw-alias-label-tertiary)',
      background: 'transparent',
    }

    const BADGE_STYLE = {
      flex: 'none',
      fontSize: '10px',
      lineHeight: '14px',
      color: 'var(--dsw-alias-label-tertiary)',
      opacity: 0.8,
    }

    /**
     * Locate the composer card this overlay actually belongs to.
     *
     * The seat is rendered inside the resident composer card, so the anchor node
     * is an ancestor-scoped key: a global `querySelector` would pick whichever
     * card happens to be first in the document and paint that conversation's
     * ghost over another one.
     */
    function composerElementsNear(anchor: any): any {
      if (typeof document === 'undefined') return null
      if (anchor === null || anchor === undefined || !anchor.isConnected) return null
      const card = anchor.closest('[data-composer-card]')
      if (card === null) return null
      const editor = card.querySelector('[contenteditable="true"]') || card.querySelector('[role="textbox"]')
      return editor === null ? null : { card, editor }
    }

    const LETTER = /\p{L}/u
    /** Scripts written right to left. Only their letters are strong: digits and marks are not. */
    const RTL_SCRIPT = /\p{Script=Arabic}|\p{Script=Hebrew}|\p{Script=Syriac}|\p{Script=Thaana}|\p{Script=Nko}|\p{Script=Samaritan}|\p{Script=Mandaic}|\p{Script=Adlam}|\p{Script=Hanifi_Rohingya}|\p{Script=Yezidi}|\p{Script=Imperial_Aramaic}|\p{Script=Phoenician}|\p{Script=Lydian}|\p{Script=Kharoshthi}|\p{Script=Old_South_Arabian}|\p{Script=Old_North_Arabian}|\p{Script=Manichaean}|\p{Script=Avestan}|\p{Script=Inscriptional_Parthian}|\p{Script=Inscriptional_Pahlavi}|\p{Script=Psalter_Pahlavi}|\p{Script=Old_Turkic}|\p{Script=Old_Hungarian}|\p{Script=Meroitic_Hieroglyphs}|\p{Script=Meroitic_Cursive}|\p{Script=Cypriot}|\p{Script=Mende_Kikakui}/u

    /** Strong right-to-left: a letter of an RTL script, or the right-to-left mark. */
    function isRtlStrong(character: string): boolean {
      return character === '\u200F' || (LETTER.test(character) && RTL_SCRIPT.test(character))
    }

    /** Strong left-to-right: any other letter, or the left-to-right mark. */
    function isLtrStrong(character: string): boolean {
      return character === '\u200E' || (LETTER.test(character) && !RTL_SCRIPT.test(character))
    }

    /** The collapsed selection inside the editor, when it is there at all. */
    function readCaret(editor: any): any {
      if (typeof window === 'undefined' || typeof document === 'undefined') return null
      const selection = window.getSelection()
      if (selection === null || selection.rangeCount === 0) return null
      const range = selection.getRangeAt(0)
      if (range === null || !range.collapsed) return null
      if (!editor.contains(range.startContainer)) return null

      const prefixRange = document.createRange()
      prefixRange.selectNodeContents(editor)
      prefixRange.setEnd(range.startContainer, range.startOffset)
      const prefix = prefixRange.toString()

      const rect = caretRect(range)
      if (rect === null) return null
      return { prefix, left: rect.left, top: rect.top, height: rect.height }
    }

    function caretRect(range: any): any {
      let rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        const rects = range.getClientRects()
        if (rects.length > 0) rect = rects[0]
      }
      if ((rect.width === 0 && rect.height === 0) || rect.top === 0 && rect.left === 0) {
        const fallback = rectBeforeCaret(range)
        if (fallback !== null) return fallback
      }
      if (rect.width === 0 && rect.height === 0) return null
      return { left: rect.left, top: rect.top, height: rect.height }
    }

    /** Measure the character before the caret when the collapsed range is empty. */
    function rectBeforeCaret(range: any): any {
      const node = range.startContainer
      const offset = range.startOffset
      if (typeof Node === 'undefined' || node === null || node.nodeType !== Node.TEXT_NODE || offset <= 0) return null
      // Step back over a whole code point so a surrogate pair is never split.
      const data = typeof node.data === 'string' ? node.data : ''
      const start = offset >= 2 && /[\uDC00-\uDFFF]/u.test(data[offset - 1] ?? '') && /[\uD800-\uDBFF]/u.test(data[offset - 2] ?? '')
        ? offset - 2
        : offset - 1
      const probe = document.createRange()
      probe.setStart(node, start)
      probe.setEnd(node, offset)
      const rect = probe.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return null
      // The caret trails the previous character in logical order: that is its right
      // edge for left-to-right text but its left edge for right-to-left text.
      const previous = data.slice(start, offset)
      return { left: isRtlStrong(previous) ? rect.left : rect.right, top: rect.top, height: rect.height }
    }

    /** Whether the caret is at the effective end of the draft. */
    function caretAtEnd(editor: any, draft: string): any {
      const caret = readCaret(editor)
      if (caret === null) return null
      const draftText = collapse(draft.trimEnd())
      const prefix = collapse(caret.prefix.trimEnd())
      if (prefix === '') return null
      // Strict equality: a prefix that also happens to be a suffix must not
      // pass, or the ghost targets (and later inserts at) a mid-draft caret.
      return draftText === prefix ? caret : null
    }

    function collapse(text: string): string {
      return text.replace(/\s+/gu, ' ').trim()
    }

    /**
     * The host paints a command's argument hint (e.g. after `/goal `) through a
     * custom property on the editor's last paragraph. A continuation drawn over it
     * would collide, so predictions step aside while a hint is showing.
     */
    const EMPTY_COMPOSER_HINTS = new Set(['', 'none', '""', "''"])

    function hasComposerHint(editor: any): boolean {
      try {
        const value = window.getComputedStyle(editor).getPropertyValue('--dsh-composer-hint').trim()
        return !EMPTY_COMPOSER_HINTS.has(value)
      } catch {
        return false
      }
    }

    /**
     * Whether text typed at the caret flows right-to-left. The last strong
     * character of the draft decides (digits and punctuation are neutral); only a
     * draft without any falls back to the editor's own direction.
     */
    function isRtlContext(direction: string | undefined, draft: string): boolean {
      const characters = Array.from(draft.slice(-MAX_DRAFT_CHARS))
      for (let index = characters.length - 1; index >= 0; index -= 1) {
        if (isRtlStrong(characters[index])) return true
        if (isLtrStrong(characters[index])) return false
      }
      return direction === 'rtl'
    }

    /**
     * Boxes of the draft's text that share the caret's visual line. Bidirectional
     * text can put earlier words on either side of the caret.
     */
    function lineTextRects(editor: any, caret: any): { left: number; right: number }[] {
      const rects: { left: number; right: number }[] = []
      try {
        const middle = caret.top + caret.height / 2
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          if ((node as Text).data === '') continue
          const range = document.createRange()
          range.selectNodeContents(node)
          if (typeof range.getClientRects !== 'function') return rects
          for (const rect of Array.from(range.getClientRects() as ArrayLike<DOMRect>)) {
            if (rect.width <= 0 || rect.height <= 0) continue
            if (rect.top <= middle && middle <= rect.bottom) rects.push({ left: rect.left, right: rect.right })
          }
        }
      } catch {
        // Without measurable text the card edges remain the only limits.
      }
      return rects
    }

    /** A half-typed `/command` or `@reference` is not a message continuation. */
    function isTriggerToken(draft: string): boolean {
      return /(?:^|\s)\/[^\s]*$/u.test(draft) || /(?:^|\s)@"?[^\s]*$/u.test(draft)
    }

    /** 流式预览只显示候选，不显示模型复述的提示词。 */
    function streamingCandidate(stream: string, mode: PredictionMode): string {
      if (stream.trim().length < STREAM_MIN_CHARS) return ''
      const lines = stream.split('\n')
      const cue = predictionLineIdentity(PREDICTION_CUES[mode])
      for (const [index, raw] of lines.entries()) {
        const line = cleanLine(raw)
        if (line === '') continue
        if (isNoPrediction(line)) return ''
        if (isPredictionPromptEcho(predictionLineIdentity(line), cue, index === lines.length - 1)) continue
        return line.length > 240 ? line.slice(0, 240) : line
      }
      return ''
    }

    function cleanLine(line: string): string {
      return line
        .trimStart()
        .replace(/^(?:[-*•]|\d+[.)])\s+/u, '')
        .replace(/^user\s*:\s*/iu, '')
        .replace(/^["'`\u201c\u201d]+|["'`\u201c\u201d]+$/gu, '')
        .replace(/\s+/gu, ' ')
        .trim()
    }

    /**
     * Join a continuation onto the draft without gluing words together.
     * Avoid repeating a separator already present in the exact draft.
     */
    function joinContinuation(draft: string, value: string) {
      if (draft === '' || value === '') return value
      if (/\s$/u.test(draft)) return value.replace(/^\s+/u, '')
      if (/^\s/u.test(value)) return value
      const last = draft.slice(-1)
      const first = value.slice(0, 1)
      // CJK text does not use a word separator; never invent one there.
      if (isCjk(last) || isCjk(first)) return value
      if (/[([{/\-—"'`]$/u.test(last)) return value
      if (/^[,.;:!?)\]}%]/u.test(first)) return value
      return ` ${value}`
    }

    function isCjk(character: string): boolean {
      return /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(character)
    }

    function sameBox(left: any, right: any): boolean {
      return (
        left !== null &&
        left !== undefined &&
        left.top === right.top &&
        left.left === right.left &&
        left.height === right.height &&
        left.right === right.right &&
        left.maxWidth === right.maxWidth &&
        left.paddingTop === right.paddingTop &&
        left.paddingBottom === right.paddingBottom &&
        left.paddingLeft === right.paddingLeft &&
        left.paddingRight === right.paddingRight &&
        left.direction === right.direction
      )
    }

    /** Parse a fully buffered SSE body, for shells that cannot stream fetch bodies. */
    function parseSseText(text: string): any[] {
      const events = []
      for (const frame of text.split('\n\n')) {
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '') continue
          try {
            events.push(JSON.parse(payload))
          } catch {
            // Ignore a malformed frame.
          }
        }
      }
      return events
    }

    /** Read one SSE body and hand every `data:` payload to the callback. */
    async function consumeStream(body: any, signal: AbortSignal, onEvent: (ev: any) => void): Promise<boolean> {
      const reader = body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let terminal = false
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (signal.aborted) break
          buffer += decoder.decode(value, { stream: true })
          let boundary = buffer.indexOf('\n\n')
          while (boundary >= 0) {
            const frame = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            for (const line of frame.split('\n')) {
              if (!line.startsWith('data:')) continue
              const payload = line.slice(5).trim()
              if (payload === '') continue
              try {
                const event = JSON.parse(payload)
                if (event.type === 'done' || event.type === 'error') terminal = true
                onEvent(event)
              } catch {
                // A malformed frame is ignored; the draft keeps working.
              }
            }
            boundary = buffer.indexOf('\n\n')
          }
        }
        return terminal
      } finally {
        if (signal.aborted) {
          try {
            await reader.cancel()
          } catch {
            // Cancelling a finished stream is harmless.
          }
        }
        reader.releaseLock()
      }
    }

const PREDICTION_PLACEHOLDER_HIDE_CSS =
  '[data-composer-card]:has([data-composer-prediction]) [data-composer-placeholder]{visibility:hidden !important;}' +
  // 宿主用 p:last-child::after 渲染命令参数提示；预测显示期间不允许它与幽灵层叠在一起。
  '[data-composer-card]:has([data-composer-prediction]) [contenteditable="true"] p:last-child::after,' +
  '[data-composer-card]:has([data-composer-prediction]) [role="textbox"] p:last-child::after{content:none !important;}'

    export function ComposerPredictionOverlay(props: any) {
      const { sessionId, useSession, useInput, inputActions, enabled = true, mode = 'all', nextEnabled, continueEnabled, t } = props
      const predictionsEnabled = enabled !== false
      const allowNext = nextEnabled !== undefined ? nextEnabled : (predictionsEnabled && mode === 'all')
      const allowContinue = continueEnabled !== undefined ? continueEnabled : (predictionsEnabled && (mode === 'continue' || mode === 'all'))
      const draft = useInput ? useInput((state: any) => (state === undefined ? '' : state.draft || '')) : ''
      const running = useSession ? useSession((state: any) => state?.running === true) : false
      const [ghost, setGhost] = React.useState(NO_GHOST)
      const [box, setBox] = React.useState<any>(null)
      const [compositionEnd, setCompositionEnd] = React.useState(0)

      const anchorRef = React.useRef(null)
      const elements = () => composerElementsNear(anchorRef.current)
      const abortRef = React.useRef<AbortController | null>(null)
      const composingRef = React.useRef(false)
      const dismissedRef = React.useRef<any>(null)
      const acceptRef = React.useRef<(() => void) | null>(null)
      const cycleRef = React.useRef<((d: number) => void) | null>(null)
      const currentRef = React.useRef('')

      const request = React.useCallback(
        async (mode: 'next' | 'continue', draftText: string) => {
          if (!sessionId || typeof sessionId !== 'string' || !sessionId.trim()) return
          if (typeof document !== 'undefined' && document.hidden) return
          abortRef.current?.abort()
          const controller = new AbortController()
          abortRef.current = controller
          setGhost({ mode, items: [], index: 0, stream: '', active: true })

          const settle = (items: string[]) => {
            if (controller.signal.aborted) return
            setGhost((previous) => {
              if (previous.mode !== mode) return previous
              if (items.length === 0) return NO_GHOST
              return { mode, items, index: 0, stream: '', active: false }
            })
          }

          try {
            const selectedRoute = getPredictionRoute()
            const payload: Record<string, any> = { sessionId, mode, draft: draftText }
            if (selectedRoute && selectedRoute.provider && selectedRoute.model) {
              payload.route = selectedRoute
            }
            const response = await fetch(ENDPOINT, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
              body: JSON.stringify(payload),
              signal: controller.signal,
            })
            if (!response.ok || controller.signal.aborted) {
              settle([])
              return
            }

            const contentType = response.headers.get('content-type') || ''
            if (!contentType.includes('text/event-stream')) {
              // Compatibility path: an older Host answers one JSON prediction.
              const payload = await response.json().catch(() => null)
              const items = Array.isArray(payload?.suggestions)
                ? payload.suggestions.filter((item: any) => typeof item === 'string' && item !== '')
                : typeof payload?.suggestion === 'string' && payload.suggestion !== ''
                  ? [payload.suggestion]
                  : []
              settle(items)
              return
            }

            if (response.body === null) {
              // Some desktop shells buffer the fetch body; parse the whole stream.
              const text = await response.text().catch(() => '')
              const done = parseSseText(text).find((event) => event.type === 'done')
              settle(
                Array.isArray(done?.items)
                  ? done.items.filter((item: any) => typeof item === 'string' && item !== '')
                  : [],
              )
              return
            }

            const terminal = await consumeStream(response.body, controller.signal, (event) => {
              if (controller.signal.aborted) return
              if (event.type === 'delta' && typeof event.text === 'string') {
                setGhost((previous) =>
                  previous.active && previous.mode === mode
                    ? { ...previous, stream: previous.stream + event.text }
                    : previous,
                )
              } else if (event.type === 'done') {
                const items = Array.isArray(event.items)
                  ? event.items.filter((item: any) => typeof item === 'string' && item !== '')
                  : []
                settle(items)
              } else if (event.type === 'error') {
                settle([])
              }
            })
            if (!terminal) settle([])
          } catch {
            // An aborted or failed prediction is silent: the composer keeps working.
            if (!controller.signal.aborted) settle([])
          }
        },
        [sessionId],
      )

      React.useEffect(() => {
        if (predictionsEnabled) return
        abortRef.current?.abort()
        setGhost(NO_GHOST)
        setBox(null)
      }, [predictionsEnabled])

      // 切换模式（如从 all 切到 continue 或 off）时，若当前处于 next 模式，立即终止请求并清空幽灵
      React.useEffect(() => {
        if (!allowNext && ghost.mode === 'next') {
          abortRef.current?.abort()
          setGhost(NO_GHOST)
          setBox(null)
        }
      }, [allowNext, ghost.mode])

      // IME composition owns the draft until it commits: no prediction work.
      React.useEffect(() => {
        const onCompositionStart = () => {
          composingRef.current = true
          abortRef.current?.abort()
          setGhost(NO_GHOST)
          setBox(null)
        }
        const onCompositionEnd = () => {
          composingRef.current = false
          setCompositionEnd(value => value + 1)
        }
        document.addEventListener('compositionstart', onCompositionStart, true)
        document.addEventListener('compositionend', onCompositionEnd, true)
        return () => {
          document.removeEventListener('compositionstart', onCompositionStart, true)
          document.removeEventListener('compositionend', onCompositionEnd, true)
        }
      }, [])

      // A different Session starts from a clean slate.
      React.useEffect(() => {
        dismissedRef.current = null
        abortRef.current?.abort()
        setGhost(NO_GHOST)
        setBox(null)
        return () => abortRef.current?.abort()
      }, [sessionId])

      // Typing invalidates what was predicted for the previous text.
      React.useEffect(() => {
        abortRef.current?.abort()
        setGhost(NO_GHOST)
        if (dismissedRef.current !== null && dismissedRef.current.draft !== draft) {
          dismissedRef.current = null
        }
      }, [draft])

      // A starting turn drops the ghost and re-arms a dismissed prediction.
      React.useEffect(() => {
        if (!running) return
        abortRef.current?.abort()
        setGhost(NO_GHOST)
        dismissedRef.current = null
      }, [running])

      // `next`: ask once the turn has settled and the composer is empty.
      React.useEffect(() => {
        if (sessionId === undefined || sessionId === null) return undefined
        if (!allowNext || running || draft !== '') return undefined
        if (dismissedRef.current !== null && dismissedRef.current.draft === draft) return undefined
        const timer = setTimeout(() => {
          if (composingRef.current) return
          void request('next', '')
        }, SETTLE_MS)
        return () => clearTimeout(timer)
      }, [sessionId, running, draft, request, allowNext, compositionEnd])

      // `continue`: ask after a pause, only with the caret at the draft's end.
      React.useEffect(() => {
        if (sessionId === undefined || sessionId === null) return undefined
        if (!allowContinue || draft.trim() === '' || draft.length < CONTINUE_MIN_CHARS) return undefined
        if (isTriggerToken(draft)) return undefined
        if (dismissedRef.current !== null && dismissedRef.current.draft === draft) return undefined
        const timer = setTimeout(() => {
          if (composingRef.current) return
          const found = elements()
          if (found === null) return
          if (caretAtEnd(found.editor, draft) === null) return
          if (hasComposerHint(found.editor)) return
          void request('continue', draft.slice(-MAX_DRAFT_CHARS))
        }, TYPE_PAUSE_MS)
        return () => clearTimeout(timer)
      }, [sessionId, draft, request, allowContinue, compositionEnd])

      // A prediction skipped while the page was hidden is retried on return.
      React.useEffect(() => {
        const onVisibility = () => {
          if (!allowNext || document.hidden) return
          if (draft !== '' || running) return
          if (currentRef.current !== '' || dismissedRef.current !== null) return
          if (sessionId === undefined || sessionId === null) return
          void request('next', '')
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => document.removeEventListener('visibilitychange', onVisibility)
      }, [draft, running, sessionId, request, allowNext])

      const rawCandidate = ghost.items.length > 0
        ? ghost.items[Math.min(ghost.index, ghost.items.length - 1)] ?? ''
        : streamingCandidate(ghost.stream, ghost.mode === 'continue' ? 'continue' : 'next')
      const current = ghost.mode === 'continue' ? joinContinuation(draft, rawCandidate) : rawCandidate
      currentRef.current = current
      const hasCandidate = current !== ''

      const visible =
        predictionsEnabled &&
        current !== '' &&
        box !== null &&
        (ghost.mode === 'next'
          ? allowNext && draft === '' && !running
          : allowContinue && draft.trim() !== '' && !isTriggerToken(draft))

      // `next` ghost spans the editor's text column.
      React.useLayoutEffect(() => {
        if (ghost.mode !== 'next') return undefined
        const measure = () => {
          const found = elements()
          if (found === null) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const cardRect = found.card.getBoundingClientRect()
          const editorRect = found.editor.getBoundingClientRect()
          if (editorRect.width <= 0 || editorRect.height <= 0) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const computed = window.getComputedStyle(found.editor)
          const lineHeight = Number.parseFloat(computed.lineHeight)
          const paddingTop = Number.parseFloat(computed.paddingTop)
          const paddingLeft = Number.parseFloat(computed.paddingLeft)
          const topInset = Number.isFinite(paddingTop) ? paddingTop : EDITOR_INSET_TOP
          const leftInset = Number.isFinite(paddingLeft) ? paddingLeft : EDITOR_INSET_LEFT
          const next: Record<string, any> = {
            top: Math.max(0, Math.round(editorRect.top - cardRect.top + topInset)),
            left: Math.max(0, Math.round(editorRect.left - cardRect.left + leftInset)),
            right: Math.max(EDITOR_INSET_RIGHT, Math.round(cardRect.right - editorRect.right + EDITOR_SCROLL_MARGIN)),
            height: Number.isFinite(lineHeight) && lineHeight > 0 ? Math.round(lineHeight) : FALLBACK_LINE_HEIGHT,
          }
          if (computed.direction === 'rtl') {
            // 从右向左书写时，光标在行首右侧：间距让到右侧，外侧键帽保留对称左留白。
            next.paddingLeft = '6px'
            next.paddingRight = '2px'
            next.direction = 'rtl'
          }
          setBox((previous: any) => (sameBox(previous, next) ? previous : next))
        }
        measure()
        const found = elements()
        let observer: ResizeObserver | undefined
        if (found !== null && typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(measure)
          observer.observe(found.card)
          observer.observe(found.editor)
        }
        window.addEventListener('resize', measure)
        return () => {
          observer?.disconnect()
          window.removeEventListener('resize', measure)
        }
      }, [ghost.mode, draft, sessionId, running, hasCandidate])

      // `continue` ghost follows the caret.
      React.useLayoutEffect(() => {
        if (ghost.mode !== 'continue') return undefined
        let frame = 0
        const measure = () => {
          frame = 0
          const found = elements()
          if (found === null) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const caret = caretAtEnd(found.editor, draft)
          if (caret === null) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const editorRect = found.editor.getBoundingClientRect()
          if (editorRect.width <= 0 || editorRect.height <= 0) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          if (hasComposerHint(found.editor)) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const cardRect = found.card.getBoundingClientRect()
          const computed = window.getComputedStyle(found.editor)
          const lineHeight = Number.parseFloat(computed.lineHeight)
          const height =
            Number.isFinite(caret.height) && caret.height > 0
              ? Math.round(caret.height)
              : Number.isFinite(lineHeight) && lineHeight > 0
                ? Math.round(lineHeight)
                : FALLBACK_LINE_HEIGHT
          const rtl = isRtlContext(computed.direction, draft)
          // LTR grows rightwards from the caret; RTL grows leftwards, so the ghost is
          // pinned by its right edge to the caret and may use the room on its left.
          const left = Math.max(0, caret.left - cardRect.left)
          // Room runs out at the card edge or at draft text already on this line.
          const lineRects = lineTextRects(found.editor, caret)
          let maxWidth: number
          if (rtl) {
            let limit = cardRect.left
            for (const rect of lineRects) if (rect.right <= caret.left + 1) limit = Math.max(limit, rect.right)
            maxWidth = caret.left - limit - 16
          } else {
            let limit = cardRect.right
            for (const rect of lineRects) if (rect.left >= caret.left - 1) limit = Math.min(limit, rect.left)
            maxWidth = limit - (cardRect.left + left) - 16
          }
          if (maxWidth < 48) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const top = caret.top - cardRect.top
          // A caret scrolled above or below the card has no honest place to draw.
          if (top < 0 || top > cardRect.height - 8) {
            setBox((previous: any) => (previous === null ? previous : null))
            return
          }
          const next: Record<string, any> = rtl
            ? {
                top: Math.round(top),
                right: Math.max(0, Math.round(cardRect.right - caret.left)),
                maxWidth: Math.round(maxWidth),
                height,
                paddingTop: '0px',
                paddingRight: '3px',
                paddingBottom: '0px',
                paddingLeft: '4px',
                direction: 'rtl',
              }
            : {
                top: Math.round(top),
                left: Math.round(left),
                maxWidth: Math.round(maxWidth),
                height,
              }
          setBox((previous: any) => (sameBox(previous, next) ? previous : next))
        }
        const schedule = () => {
          if (frame === 0) frame = requestAnimationFrame(measure)
        }
        measure()
        document.addEventListener('selectionchange', schedule)
        document.addEventListener('scroll', schedule, true)
        const found = elements()
        window.addEventListener('resize', schedule)
        let observer: ResizeObserver | undefined
        if (found !== null && typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(schedule)
          observer.observe(found.card)
          observer.observe(found.editor)
        }
        // The host may switch on a command hint (a custom property set through
        // style or class) after the ghost is already up: re-measure right away.
        let mutations: MutationObserver | undefined
        if (found !== null && typeof MutationObserver === 'function') {
          mutations = new MutationObserver(schedule)
          const filter = { attributes: true, attributeFilter: ['style', 'class'] }
          mutations.observe(found.editor, filter)
          mutations.observe(found.card, filter)
        }
        return () => {
          if (frame !== 0) cancelAnimationFrame(frame)
          document.removeEventListener('selectionchange', schedule)
          document.removeEventListener('scroll', schedule, true)
          window.removeEventListener('resize', schedule)
          observer?.disconnect()
          mutations?.disconnect()
        }
      }, [ghost.mode, draft, sessionId, running, hasCandidate])

      const accept = () => {
        const value = currentRef.current
        if (value === '' || ghost.active) return
        const expected = ghost.mode === 'continue' ? draft + value : value
        dismissedRef.current = { draft: expected }
        abortRef.current?.abort()
        setGhost(NO_GHOST)
        setBox(null)
        try {
          // A refused insertion must never be bypassed by replacing the draft.
          if (inputActions.insertText(value, inputActions.captureInsertion()) !== true) return
        } catch {
          return
        }
        // Accepting leaves an editable draft: hand the keyboard back to the editor.
        try {
          const found = elements()
          if (found !== null && !found.card.contains(document.activeElement)) found.editor.focus()
        } catch {
          // Focus is a courtesy, never a failure.
        }
      }
      acceptRef.current = accept

      const cycle = (delta: number) => {
        setGhost((previous) => {
          if (previous.items.length <= 1) return previous
          const index = (previous.index + delta + previous.items.length) % previous.items.length
          return { ...previous, index }
        })
      }
      cycleRef.current = cycle

      React.useEffect(() => {
        if (!visible) return undefined
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.defaultPrevented) return
          // An IME candidate window owns the keyboard while composing.
          if (event.isComposing === true || event.keyCode === 229) return
          const found = elements()
          if (found === null) return
          const target = typeof Node !== 'undefined' && event.target instanceof Node ? event.target : null
          const inEditor = found.editor.contains(document.activeElement)
          const inCard =
            found.card.contains(document.activeElement) || (target !== null && found.card.contains(target))
          if (!inCard) return
          if (event.key === 'Escape') {
            // Dismiss only this suggestion: keep the gesture away from the
            // composer's own Escape handling (the Esc-Esc stop sequence).
            event.preventDefault()
            event.stopPropagation()
            dismissedRef.current = { draft }
            abortRef.current?.abort()
            setGhost(NO_GHOST)
            setBox(null)
            return
          }
          if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            if (ghost.items.length <= 1) return
            event.preventDefault()
            event.stopPropagation()
            cycleRef.current?.(event.key === 'ArrowDown' ? 1 : -1)
            return
          }
          if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
          // Tab belongs to the editor only; on composer controls it must keep
          // its normal focus-traversal behavior.
          if (!inEditor || ghost.active) return
          if (ghost.mode === 'continue' && caretAtEnd(found.editor, draft) === null) return
          if (ghost.mode === 'continue' && hasComposerHint(found.editor)) {
            // The host's command hint took the line: withdraw the ghost, leave Tab alone.
            abortRef.current?.abort()
            setGhost(NO_GHOST)
            setBox(null)
            return
          }
          event.preventDefault()
          event.stopPropagation()
          acceptRef.current?.()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [visible, draft, ghost.items.length, ghost.active, ghost.mode])

      const anchor = h('span', {
        ref: anchorRef,
        'data-composer-prediction-anchor': '',
        'aria-hidden': 'true',
        style: { display: 'none' },
      })

      if (!visible || box === null) return anchor

      return renderPredictionGhost({
        ghost,
        box,
        current,
        t,
        anchor,
      })
    }

export function renderPredictionGhost(options: {
  ghost: { mode: string; items: string[]; index: number; active: boolean; stream?: string }
  box: { top?: number; left?: number; right?: number; width?: number; height?: number; maxWidth?: number; paddingTop?: string; paddingRight?: string; paddingBottom?: string; paddingLeft?: string; direction?: string }
  current: string
  t: (key: string) => string
  anchor?: React.ReactNode
}): React.ReactElement {
  const { ghost, box, current, t, anchor } = options
  const continuation = ghost.mode === 'continue'
  const style = continuation ? CONTINUE_GHOST_STYLE : NEXT_GHOST_STYLE
  const showKeycap = !ghost.active && (!continuation || (box.maxWidth ?? 0) >= 96)
  const showBadge = ghost.items.length > 1

  return h(React.Fragment, null,
    h('style', null, PREDICTION_PLACEHOLDER_HIDE_CSS),
    h('span', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', style: { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' } }, ghost.active ? '' : (t('input.prediction.dismiss') || current)),
    h('div',
      {
        style: { ...style, ...box, direction: box.direction === 'rtl' ? 'rtl' : 'ltr' },
        'aria-hidden': 'true',
        'data-composer-prediction': ghost.mode,
        title: current,
      },
      h('span', { style: continuation ? CONTINUE_TEXT_STYLE : TEXT_STYLE }, current),
      showBadge ? h('span', { style: BADGE_STYLE, title: t('input.prediction.more') }, `${ghost.index + 1}/${ghost.items.length}`) : null,
      showKeycap ? h('kbd', { style: KEYCAP_STYLE, title: t('input.prediction.tab') }, 'Tab') : null,
    ),
    anchor ?? null,
  )
}

// 导出被单测引用的算法与样式
export { joinContinuation, parseSseText, streamingCandidate, cleanLine, consumeStream, PREDICTION_PLACEHOLDER_HIDE_CSS }
