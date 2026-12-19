import React, { useEffect, useState } from 'react';
import { X, FileText, BookOpen, Percent, Layers, Copy, Check } from 'lucide-react';

export function CitationModal({ citation, onClose }) {
  const [copiedKey, setCopiedKey] = useState(null);

  useEffect(() => {
    if (!citation) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [citation, onClose]);

  if (!citation) return null;

  const currentKey = `${citation.document_id || ''}:${citation.chunk_index ?? ''}:${citation.content_snippet || ''}`;
  const copied = copiedKey === currentKey;

  const handleCopy = () => {
    navigator.clipboard?.writeText(citation.content_snippet || '');
    setCopiedKey(currentKey);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const scorePct = Math.round((citation.similarity_score || 0) * 100);

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="flex items-center gap-3" style={{ minWidth: 0 }}>
            <div className="kpi-icon-box" style={{ flexShrink: 0 }}>
              <FileText size={17} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 className="card-title truncate" style={{ maxWidth: '500px' }}>
                {citation.document_name}
              </h3>
              <div className="card-subtitle">Verifiable Grounded Source Citation</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost btn-icon"
            aria-label="Close citation modal"
          >
            <X size={16} />
          </button>
        </div>

        <div
          className="flex items-center gap-2 flex-wrap"
          style={{
            padding: '10px 22px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-input)',
          }}
        >
          <span className="badge badge-info">
            <BookOpen size={12} />
            <span>Page {citation.page_number ?? 1}</span>
          </span>
          <span className="badge badge-violet">
            <Layers size={12} />
            <span>Chunk #{citation.chunk_index ?? 0}</span>
          </span>
          <span className="badge badge-ok">
            <Percent size={12} />
            <span>{scorePct}% Semantic Relevance</span>
          </span>
          {citation.source_type === 'live_stream' && (
            <span className="badge badge-warn">Live Stream Record</span>
          )}
        </div>

        <div className="modal-body">
          <div className="flex items-center justify-between">
            <span className="metric-label">Extracted Source Text</span>
            <button type="button" onClick={handleCopy} className="btn btn-ghost btn-sm">
              {copied ? (
                <>
                  <Check size={13} style={{ color: 'var(--accent-emerald)' }} />
                  <span style={{ color: 'var(--accent-emerald)' }}>Copied</span>
                </>
              ) : (
                <>
                  <Copy size={13} />
                  <span>Copy Excerpt</span>
                </>
              )}
            </button>
          </div>
          <div className="code-block">{citation.content_snippet}</div>
        </div>

        <div className="modal-footer">
          <button type="button" onClick={onClose} className="btn btn-primary btn-sm">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default CitationModal;
