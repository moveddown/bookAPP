import { ignoreFailure } from '../../shared/ignore-failure'
import React, { useRef, useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import { useLocaleStore } from '../../stores/locale-store'

interface MarkdownContentProps {
  content: string
  streaming?: boolean
}

export default function MarkdownContent({ content, streaming }: MarkdownContentProps) {
  const segments = parseThinkSegments(content)

  return (
    <div className="assistant-content w-full">
      {segments.map((seg, i) =>
        seg.type === 'think' ? (
          <ThinkingBlock key={`think-${i}`} content={seg.content} streaming={streaming && i === segments.length - 1} />
        ) : (
          <React.Fragment key={`md-${i}`}>
            {renderLines(seg.content.split(/\r?\n/))}
          </React.Fragment>
        )
      )}
      {streaming && <StreamingCursor />}
    </div>
  )
}

function renderLines(lines: string[]): React.ReactNode {
  const elements: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.startsWith('```')) {
      const lang = line.slice(3).trim()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      elements.push(
        <CodeBlock key={i} lang={lang} code={codeLines.join('\n')} />
      )
      i++
      continue
    }

    if (line.startsWith('### ')) {
      elements.push(
        <div key={i} className="font-semibold mt-3 mb-1 text-sm"
          style={{ color: 'var(--ink)' }}>
          {renderInline(line.slice(4))}
        </div>
      )
    } else if (line.startsWith('## ')) {
      elements.push(
        <div key={i} className="font-semibold mt-3 mb-1 text-sm"
          style={{ color: 'var(--ink)' }}>
          {renderInline(line.slice(3))}
        </div>
      )
    } else if (line.startsWith('# ')) {
      elements.push(
        <div key={i} className="font-bold mt-3 mb-1 text-base"
          style={{ color: 'var(--ink)' }}>
          {renderInline(line.slice(2))}
        </div>
      )
    }
    else if (line.match(/^[-*+] /)) {
      elements.push(
        <div key={i} className="flex gap-1.5 my-0.5">
          <span style={{ color: 'var(--ink-3)' }} className="flex-shrink-0 mt-[1px]">•</span>
          <span>{renderInline(line.slice(2))}</span>
        </div>
      )
    }
    else if (line.match(/^\d+\. /)) {
      const match = line.match(/^(\d+)\. (.*)$/)
      if (match) {
        elements.push(
          <div key={i} className="flex gap-1.5 my-0.5">
            <span style={{ color: 'var(--ink-3)' }} className="flex-shrink-0 min-w-[16px]">
              {match[1]}.
            </span>
            <span>{renderInline(match[2])}</span>
          </div>
        )
      }
    }
    else if (line.match(/^---+$/) || line.match(/^===+$/)) {
      elements.push(
        <hr key={i} className="my-2" style={{ borderColor: 'var(--rule-strong)' }} />
      )
    }
    else if (line.startsWith('> ')) {
      elements.push(
        <div
          key={i}
          className="pl-3 py-0.5 my-1 text-xs italic"
          style={{
            borderLeft: '3px solid var(--accent)',
            color: 'var(--ink-2)',
          }}
        >
          {renderInline(line.slice(2))}
        </div>
      )
    }
    else if (line.trimStart().startsWith('|')) {
      const tableLines: string[] = [line]
      while (i + 1 < lines.length && lines[i + 1].trimStart().startsWith('|')) {
        i++
        tableLines.push(lines[i])
      }
      elements.push(<MarkdownTable key={i} lines={tableLines} />)
    }
    else if (line.trim() === '') {
      elements.push(<div key={i} className="h-2" />)
    }
    else {
      elements.push(
        <p key={i} className="my-0.5 leading-relaxed">
          {renderInline(line)}
        </p>
      )
    }

    i++
  }

  return elements
}

function renderInline(text: string): React.ReactNode {
  const parts: React.ReactNode[] = []
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }

    const token = match[0]
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={match.index} className="font-semibold"
          style={{ color: 'var(--ink)' }}>
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={match.index}>{token.slice(1, -1)}</em>)
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={match.index}
          className="px-1 py-0.5 rounded text-xs font-mono"
          style={{
            backgroundColor: 'var(--wash)',
            color: 'var(--accent)',
            border: '1px solid var(--rule-strong)',
          }}
        >
          {token.slice(1, -1)}
        </code>
      )
    }

    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }

  return parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : parts
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const text = useLocaleStore(s => s.text)
  const codeRef = useRef<HTMLElement>(null)

  const handleCopy = () => {
    ignoreFailure('copy code to clipboard failed', () => navigator.clipboard.writeText(code))
  }

  return (
    <div
      className="my-2 rounded-lg overflow-hidden"
      style={{ border: '1px solid var(--rule-strong)' }}
    >
      <div
        className="flex items-center justify-between px-3 py-1.5"
        style={{
          backgroundColor: 'var(--wash)',
          borderBottom: '1px solid var(--rule-strong)',
        }}
      >
        <span className="text-[0.7rem] font-mono" style={{ color: 'var(--ink-3)' }}>
          {lang || 'text'}
        </span>
        <button
          onClick={handleCopy}
          className="text-[0.7rem] px-2 py-0.5 rounded transition-opacity hover:opacity-100 opacity-60"
          style={{ color: 'var(--ink-2)' }}
          onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--rule-strong)')}
          onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          {text('复制', 'Copy', 'コピー')}
        </button>
      </div>
      <pre
        className="p-3 text-xs leading-relaxed font-mono whitespace-pre-wrap break-all"
        style={{
          backgroundColor: 'var(--surface)',
          color: 'var(--ink)',
          margin: 0,
        }}
      >
        <code ref={codeRef}>{code}</code>
      </pre>
    </div>
  )
}

export function StreamingCursor() {
  return (
    <span
      className="inline-block w-[3px] h-3 ml-0.5 rounded-sm align-middle"
      style={{
        backgroundColor: 'var(--accent)',
        animation: 'agent-cursor-blink 0.8s ease-in-out infinite',
      }}
    />
  )
}

function ThinkingBlock({ content, streaming }: { content: string; streaming?: boolean }) {
  const text = useLocaleStore(s => s.text)
  const [expanded, setExpanded] = useState(false)
  const trimmed = content.trim()
  if (!trimmed && !streaming) return null

  return (
    <div
      className="my-2 rounded-lg overflow-hidden transition-all duration-200"
      style={{
        border: '1px solid var(--rule-strong)',
        backgroundColor: 'color-mix(in srgb, var(--accent) 3%, transparent)',
      }}
    >
      <button
        onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center gap-1.5 px-3 py-1.5 text-xs transition-colors"
        style={{ color: 'var(--ink-3)' }}
        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--wash)')}
        onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
      >
        <Brain size={13} style={{ color: 'var(--accent)', opacity: 0.7 }} />
        <span className="font-medium" style={{ color: 'var(--ink-2)' }}>
          {streaming ? text('正在思考…', 'Thinking…', '思考中…') : text('思考过程', 'Thinking process', '思考過程')}
        </span>
        {streaming && (
          <span
            className="inline-block w-1.5 h-1.5 rounded-full ml-1"
            style={{
              backgroundColor: 'var(--accent)',
              animation: 'tool-pulse 1.2s ease-in-out infinite',
            }}
          />
        )}
        <ChevronRight
          size={12}
          className="ml-auto transition-transform duration-200"
          style={{ transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)' }}
        />
      </button>

      {expanded && (
        <div
          className="px-3 pb-2 text-xs leading-relaxed"
          style={{
            color: 'var(--ink-3)',
            borderTop: '1px solid var(--rule-strong)',
            maxHeight: 300,
            overflowY: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {trimmed}
        </div>
      )}
    </div>
  )
}

function MarkdownTable({ lines }: { lines: string[] }) {
  const parseRow = (line: string): string[] =>
    line.split('|').slice(1, -1).map(cell => cell.trim())

  if (lines.length < 2) {
    return <p className="my-0.5 leading-relaxed">{lines.join('\n')}</p>
  }

  const headerCells = parseRow(lines[0])
  const startRow = lines[1].includes('---') ? 2 : 1
  const bodyRows = lines.slice(startRow).map(parseRow)

  return (
    <div className="my-2 overflow-x-auto rounded-md" style={{ border: '1px solid var(--rule-strong)' }}>
      <table className="w-full text-xs" style={{ borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ backgroundColor: 'var(--wash)' }}>
            {headerCells.map((cell, j) => (
              <th
                key={j}
                className="px-3 py-1.5 text-left font-semibold"
                style={{
                  color: 'var(--ink)',
                  borderBottom: '1px solid var(--rule-strong)',
                  whiteSpace: 'nowrap',
                }}
              >
                {renderInline(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bodyRows.map((row, ri) => (
            <tr
              key={ri}
              style={{
                borderBottom: ri < bodyRows.length - 1 ? '1px solid var(--rule-strong)' : undefined,
              }}
              onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--wash)')}
              onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
            >
              {row.map((cell, ci) => (
                <td key={ci} className="px-3 py-1.5" style={{ color: 'var(--ink-2)' }}>
                  {renderInline(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface ContentSegment {
  type: 'think' | 'markdown'
  content: string
}

function parseThinkSegments(content: string): ContentSegment[] {
  const segments: ContentSegment[] = []
  const thinkOpenRegex = /<think>/gi
  const thinkCloseRegex = /<\/think>/gi

  let lastIndex = 0
  let openMatch: RegExpExecArray | null

  while ((openMatch = thinkOpenRegex.exec(content)) !== null) {
    if (openMatch.index > lastIndex) {
      const md = content.slice(lastIndex, openMatch.index).trim()
      if (md) segments.push({ type: 'markdown', content: md })
    }

    thinkCloseRegex.lastIndex = openMatch.index + openMatch[0].length
    const closeMatch = thinkCloseRegex.exec(content)

    if (closeMatch) {
      const thinkContent = content.slice(openMatch.index + openMatch[0].length, closeMatch.index)
      segments.push({ type: 'think', content: thinkContent })
      lastIndex = closeMatch.index + closeMatch[0].length
      thinkOpenRegex.lastIndex = lastIndex
    } else {
      const thinkContent = content.slice(openMatch.index + openMatch[0].length)
      segments.push({ type: 'think', content: thinkContent })
      lastIndex = content.length
      break
    }
  }

  if (lastIndex < content.length) {
    const md = content.slice(lastIndex).trim()
    if (md) segments.push({ type: 'markdown', content: md })
  }

  if (segments.length === 0) {
    segments.push({ type: 'markdown', content })
  }

  return segments
}
