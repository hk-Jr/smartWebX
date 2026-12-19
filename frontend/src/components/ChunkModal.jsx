import React, { useEffect } from 'react';
import { X, Layers, Hash, BookOpen } from 'lucide-react';

export function ChunkModal({ document: doc, onClose }) {
  useEffect(() => {
    if (!doc) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [doc, onClose]);

  if (!doc) return null;

  const chunks = Array.isArray(doc.chunks) ? doc.chunks : [];
  const totalChunks = chunks.length || doc.total_chunks || 0;

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="flex items-center gap-3" style={{ minWidth: 0 }}>
            <div className="kpi-icon-box" style={{ flexShrink: 0 }}>
              <Layers size={17} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 className="card-title truncate" style={{ maxWidth: '500px' }}>
                {doc.original_name}
              </h3>
              <div className="card-subtitle">
                Indexed Chunks ({totalChunks}) • {doc.total_pages ?? 1} Pages •{' '}
                {((doc.file_size || 0) / 1024).toFixed(1)} KB
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost btn-icon"
            aria-label="Close chunk inspector"
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {chunks.length === 0 ? (
            <div className="empty-state">
              <span>No chunks available for this document.</span>
            </div>
          ) : (
            <div className="chunk-list">
              {chunks.map((chunk) => (
                <div key={chunk.id || chunk.chunk_index} className="chunk-item">
                  <div className="chunk-meta">
                    <span className="flex items-center gap-1" style={{ color: 'var(--accent-cyan)', fontWeight: 700 }}>
                      <Hash size={13} />
                      <span>Chunk #{chunk.chunk_index}</span>
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="flex items-center gap-1">
                        <BookOpen size={13} />
                        <span>Page {chunk.page_number ?? 1}</span>
                      </span>
                      <span>~{chunk.token_count ?? 0} tokens</span>
                    </div>
                  </div>
                  <div className="chunk-content">{chunk.content}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" onClick={onClose} className="btn btn-primary btn-sm">
            Close Inspector
          </button>
        </div>
      </div>
    </div>
  );
}

export default ChunkModal;
