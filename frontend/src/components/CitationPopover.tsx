import { useEffect, useRef } from 'react';
import { BookOpen, Calendar, FileCheck2, GitCommitHorizontal, X } from 'lucide-react';
import type { CitationItem } from '../types/api';

interface CitationPopoverProps {
  citation: CitationItem | null;
  onClose: () => void;
}

export function CitationPopover({ citation, onClose }: CitationPopoverProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!citation) {
      return;
    }
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [citation, onClose]);

  if (!citation) {
    return null;
  }

  const sectionLabel = citation.section_id.startsWith('§')
    ? citation.section_id
    : `§${citation.section_id}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="citation-dialog-title"
      onClick={onClose}
    >
      <div
        className="animate-ops-reveal w-full max-w-lg overflow-hidden rounded-2xl border border-rule-strong bg-panel text-ink shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-rule bg-inset/60 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 border border-action-border bg-action-bg px-2 py-0.5 font-mono text-xs font-medium text-action">
                <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {citation.doc_id} {sectionLabel}
              </span>
              {citation.effective_date && (
                <span className="inline-flex items-center gap-1 border border-rule bg-panel px-2 py-0.5 text-xs text-ink-muted">
                  <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                  Effective {citation.effective_date}
                </span>
              )}
            </div>
            <h3 id="citation-dialog-title" className="mt-1.5 text-sm font-semibold text-ink">
              {citation.title || 'Policy clause reference'}
            </h3>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close policy citation details"
            className="ops-transition flex h-8 w-8 shrink-0 items-center justify-center border border-transparent text-ink-muted hover:border-rule hover:bg-panel hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-3 px-4 py-4">
          {citation.supersedes && citation.supersedes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border border-chaos-border bg-chaos-bg px-3 py-2 text-xs text-chaos">
              <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="font-semibold">Supersedes prior clauses:</span>
              {citation.supersedes.map((sup) => (
                <span
                  key={sup}
                  className="border border-chaos-border/70 bg-panel px-1.5 py-0.5 font-mono text-[11px] font-medium text-chaos"
                >
                  {sup}
                </span>
              ))}
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <FileCheck2 className="h-3.5 w-3.5 text-verify" aria-hidden="true" />
              Retrieved policy text
            </div>
            <blockquote className="max-h-72 overflow-y-auto border-l-2 border-action bg-canvas px-3.5 py-3 text-sm leading-relaxed text-ink-secondary ops-scroll">
              {citation.snippet || 'Exact clause text was referenced directly by the deterministic policy engine.'}
            </blockquote>
          </div>
        </div>

        <div className="flex items-center justify-end border-t border-rule bg-inset/40 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="ops-transition rounded-full border border-rule-strong bg-panel px-3.5 py-1.5 text-xs font-medium text-ink hover:bg-inset active:translate-y-px"
          >
            Close clause
          </button>
        </div>
      </div>
    </div>
  );
}
