import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BookOpen, Calendar, FileCheck2, GitCommitHorizontal, X } from 'lucide-react';
import type { CitationItem } from '../types/api';
import { UXD_SPRING, UXD_SPRING_SNAPPY } from '../lib/motion';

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
    const timer = window.setTimeout(() => closeButtonRef.current?.focus(), 30);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [citation, onClose]);

  const sectionLabel = citation
    ? citation.section_id.startsWith('§')
      ? citation.section_id
      : `§${citation.section_id}`
    : '';

  return (
    <AnimatePresence>
      {citation && (
        <motion.div
          key="citation-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-labelledby="citation-dialog-title"
          onClick={onClose}
        >
          <motion.div
            key="citation-sheet"
            initial={{ opacity: 0, scale: 0.91, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 12 }}
            transition={UXD_SPRING}
            data-lenis-prevent
            className="uxd-tactile-shell w-full max-w-lg overflow-hidden rounded-3xl text-ink"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-rule/80 bg-panel/85 px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-iris-border bg-iris-bg px-2.5 py-0.5 font-mono text-xs font-medium text-iris">
                    <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {citation.doc_id} {sectionLabel}
                  </span>
                  {citation.effective_date && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rule bg-panel px-2.5 py-0.5 text-xs text-ink-muted">
                      <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                      Effective {citation.effective_date}
                    </span>
                  )}
                </div>
                <h3 id="citation-dialog-title" className="mt-2 text-sm font-semibold text-ink">
                  {citation.title || 'Policy clause reference'}
                </h3>
              </div>
              <motion.button
                ref={closeButtonRef}
                type="button"
                whileTap={{ scale: 0.9 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={onClose}
                aria-label="Close policy citation details"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-rule bg-canvas text-ink-muted transition-colors hover:bg-inset hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </motion.button>
            </div>

            <div className="space-y-3 px-5 py-4">
              {citation.supersedes && citation.supersedes.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...UXD_SPRING_SNAPPY, delay: 0.06 }}
                  className="flex flex-wrap items-center gap-1.5 rounded-xl border border-chaos-border bg-chaos-bg px-3 py-2 text-xs text-chaos"
                >
                  <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="font-semibold">Supersedes prior clauses:</span>
                  {citation.supersedes.map((sup) => (
                    <span
                      key={sup}
                      className="rounded-full border border-chaos-border/70 bg-panel px-2 py-0.5 font-mono text-[11px] font-medium text-chaos"
                    >
                      {sup}
                    </span>
                  ))}
                </motion.div>
              )}

              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted">
                  <FileCheck2 className="h-3.5 w-3.5 text-verify" aria-hidden="true" />
                  Retrieved policy text
                </div>
                <blockquote className="uxd-inner-card max-h-72 overflow-y-auto rounded-xl border-l-2 border-l-iris px-4 py-3 text-sm leading-relaxed text-ink-secondary ops-scroll">
                  {citation.snippet ||
                    'Exact clause text was referenced directly by the deterministic policy engine.'}
                </blockquote>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-rule/80 bg-panel/85 px-5 py-3">
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.95 }}
                transition={UXD_SPRING_SNAPPY}
                onClick={onClose}
                className="uxd-pill-dark rounded-full px-4 py-1.5 text-xs font-semibold text-white"
              >
                Close clause
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
