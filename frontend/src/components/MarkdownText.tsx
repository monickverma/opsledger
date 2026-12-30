import React from 'react';
import type { CitationItem } from '../types/api';

interface MarkdownTextProps {
  text: string;
  citations?: CitationItem[];
  onSelectCitation?: (citation: CitationItem) => void;
}

const SINGLE_CITATION_REGEX =
  /([A-Za-z0-9][A-Za-z0-9_-]*)\s*(?:§\s*|(?:section|sec\.?)\s+)([A-Za-z0-9._-]+)/gi;
const CITATION_BRACKET_REGEX =
  /^\[((?:[A-Za-z0-9][A-Za-z0-9_-]*\s*(?:§\s*|(?:section|sec\.?)\s+)[A-Za-z0-9._-]+)(?:\s*[,;]\s*[A-Za-z0-9][A-Za-z0-9_-]*\s*(?:§\s*|(?:section|sec\.?)\s+)[A-Za-z0-9._-]+)*)\]$/i;

function extractBracketCitations(inner: string): Array<{ docPart: string; secPart: string; display: string }> {
  const results: Array<{ docPart: string; secPart: string; display: string }> = [];
  SINGLE_CITATION_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SINGLE_CITATION_REGEX.exec(inner)) !== null) {
    const docPart = m[1].trim();
    const secPart = m[2].trim().replace(/^§/, '');
    results.push({ docPart, secPart, display: `${docPart} §${secPart}` });
  }
  return results;
}

function findCitationMatch(docPart: string, secPart: string, citations: CitationItem[]): CitationItem {
  const cleanSec = secPart.replace(/^§/, '').trim();

  const exact = citations.find((c) => {
    const cSec = c.section_id.replace(/^§/, '').trim();
    return (
      c.doc_id.toLowerCase() === docPart.toLowerCase() &&
      (cleanSec === '' || cSec.toLowerCase() === cleanSec.toLowerCase())
    );
  });
  if (exact) {
    return exact;
  }

  const byDoc = citations.find(
    (c) =>
      c.doc_id.toLowerCase().includes(docPart.toLowerCase()) ||
      docPart.toLowerCase().includes(c.doc_id.toLowerCase()),
  );
  if (byDoc) {
    return byDoc;
  }

  return {
    doc_id: docPart,
    section_id: cleanSec ? `§${cleanSec}` : '§',
    title: 'Referenced policy clause',
    snippet: 'This clause was cited in the response. Inspect the Retrieval span in Execution Trace for full ranked chunks.',
    effective_date: '',
    supersedes: [],
  };
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function renderInline(
  text: string,
  citations: CitationItem[],
  onSelectCitation?: (citation: CitationItem) => void,
  keyPrefix = 'in',
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Combined tokenizer for single/multi citations, inline code, links, bold, and italic
  const tokenRegex =
    /(\[(?:[A-Za-z0-9][A-Za-z0-9_-]*\s*(?:§\s*|(?:section|sec\.?)\s+)[A-Za-z0-9._-]+)(?:\s*[,;]\s*[A-Za-z0-9][A-Za-z0-9_-]*\s*(?:§\s*|(?:section|sec\.?)\s+)[A-Za-z0-9._-]+)*\]|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*)/gi;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    const citMatch = CITATION_BRACKET_REGEX.exec(token);
    if (citMatch) {
      const parsedCits = extractBracketCitations(citMatch[1]);
      parsedCits.forEach((parsed, cIdx) => {
        const item = findCitationMatch(parsed.docPart, parsed.secPart, citations);
        nodes.push(
          <button
            key={`${key}-c${cIdx}`}
            type="button"
            onClick={() => onSelectCitation?.(item)}
            className="ops-transition mx-0.5 inline-flex items-center rounded-full border border-iris-border bg-iris-bg px-2 py-0.5 align-baseline font-mono text-[11px] font-medium leading-tight text-iris hover:border-iris hover:bg-iris hover:text-white"
            title={`Inspect policy clause ${parsed.display}`}
          >
            {parsed.display}
          </button>,
        );
      });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded-md border border-rule bg-inset px-1.5 py-0.5 font-mono text-[12px] text-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[') && token.includes('](') && token.endsWith(')')) {
      const sep = token.indexOf('](');
      const label = token.slice(1, sep);
      const href = token.slice(sep + 2, -1);
      if (isSafeHttpUrl(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-action/60 underline-offset-2 text-action hover:decoration-action"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-ink">
          {renderInline(token.slice(2, -2), citations, onSelectCitation, `${key}-b`)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), citations, onSelectCitation, `${key}-i`)}
        </em>,
      );
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export function MarkdownText({ text, citations = [], onSelectCitation }: MarkdownTextProps) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="my-2 overflow-x-auto border border-rule bg-inset p-2.5 font-mono text-xs leading-relaxed text-ink ops-scroll"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = headingMatch[2];
      const headingClass =
        level === 1
          ? 'mt-2.5 mb-1 text-sm font-semibold text-ink'
          : 'mt-2 mb-1 text-[13px] font-semibold text-ink';
      blocks.push(
        <div key={`h-${i}`} className={headingClass}>
          {renderInline(content, citations, onSelectCitation, `h-${i}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());

      const headers = parseRow(line);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="my-2 overflow-x-auto border border-rule bg-panel ops-scroll">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-rule bg-inset/70">
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2.5 py-1.5 font-semibold text-ink-secondary">
                    {renderInline(h, citations, onSelectCitation, `th-${i}-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="border-b border-rule/70 last:border-b-0">
                  {r.map((cell, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-ink-secondary">
                      {renderInline(cell, citations, onSelectCitation, `td-${i}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-1.5 list-disc space-y-1 pl-5 text-[13.5px] leading-relaxed text-ink-secondary">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, citations, onSelectCitation, `uli-${i}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-1.5 list-decimal space-y-1 pl-5 text-[13.5px] leading-relaxed text-ink-secondary">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, citations, onSelectCitation, `oli-${i}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (coalesce contiguous lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,3}\s+|[-*•]\s+|\d+\.\s+|```)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="my-1.5 text-[13.5px] leading-relaxed text-ink-secondary first:mt-0 last:mb-0">
        {renderInline(paraLines.join(' '), citations, onSelectCitation, `p-${i}`)}
      </p>,
    );
  }

  return <div className="max-w-[74ch] space-y-1 break-words">{blocks}</div>;
}
