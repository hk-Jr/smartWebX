import React, { useState } from 'react';
import {
  UploadCloud,
  FileText,
  Search,
  RefreshCw,
  Trash2,
  Eye,
  CheckCircle2,
  Clock,
  AlertCircle,
} from 'lucide-react';
import { api } from '../services/api.js';
import { ChunkModal } from './ChunkModal.jsx';

export function DocumentsView({ documents, loading, onRefresh }) {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedDoc, setSelectedDoc] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [actionInProgress, setActionInProgress] = useState(null);
  const [dragActive, setDragActive] = useState(false);

  const safeDocs = Array.isArray(documents) ? documents : [];

  const handleFileUpload = async (files) => {
    if (!files || files.length === 0 || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      await api.uploadDocuments(Array.from(files));
      if (onRefresh) {
        await onRefresh();
      }
    } catch (err) {
      setUploadError(err?.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id, name) => {
    if (
      !window.confirm(
        `Are you sure you want to delete "${name}"? This removes all vector embeddings and chunks permanently.`
      )
    ) {
      return;
    }
    setActionInProgress(id);
    setActionError(null);
    try {
      await api.deleteDocument(id);
      if (selectedDoc?.id === id) {
        setSelectedDoc(null);
      }
      if (onRefresh) {
        await onRefresh();
      }
    } catch (err) {
      setActionError(`Delete failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setActionInProgress(null);
    }
  };

  const handleReprocess = async (id) => {
    setActionInProgress(id);
    setActionError(null);
    try {
      await api.reprocessDocument(id);
      if (onRefresh) {
        await onRefresh();
      }
    } catch (err) {
      setActionError(`Reprocessing failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setActionInProgress(null);
    }
  };

  const handleViewChunks = async (doc) => {
    setActionError(null);
    try {
      const detailed = await api.getDocument(doc.id);
      setSelectedDoc(detailed);
    } catch {
      setSelectedDoc(doc);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!uploading) setDragActive(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (!uploading && e.dataTransfer?.files?.length) {
      handleFileUpload(e.dataTransfer.files);
    }
  };

  const filteredDocs = safeDocs.filter((doc) => {
    const name = (doc.original_name || '').toLowerCase();
    const matchesSearch = name.includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === 'all' || doc.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="knowledge-container">
      {/* Upload Dropzone */}
      <div className="card">
        <label
          className={`dropzone ${dragActive ? 'active' : ''}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <UploadCloud size={38} style={{ color: 'var(--accent-cyan)' }} />
          <div style={{ fontWeight: 700, fontSize: '14px' }}>
            {uploading
              ? 'Processing & Indexing Document Vectors...'
              : 'Click to upload or drag & drop documents'}
          </div>
          <div className="text-secondary" style={{ fontSize: '12px' }}>
            Supports PDF, DOCX, TXT, and Markdown files (up to 50MB, multi-file)
          </div>
          <input
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.md"
            onChange={(e) => {
              if (e.target.files?.length) {
                handleFileUpload(e.target.files);
                e.target.value = '';
              }
            }}
            disabled={uploading}
            className="sr-only"
          />
        </label>

        {uploadError && (
          <div className="alert alert-error mt-3">
            <div className="flex items-center gap-2">
              <AlertCircle size={14} />
              <span>{uploadError}</span>
            </div>
            <button
              type="button"
              onClick={() => setUploadError(null)}
              className="btn btn-ghost btn-sm"
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {/* Search & Status Filters */}
      <div className="toolbar-row">
        <div className="search-input-wrap">
          <Search size={15} className="search-icon" />
          <input
            type="text"
            placeholder="Search documents by name..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="input"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="pill-tabs" role="tablist" aria-label="Filter documents by status">
            {['all', 'indexed', 'processing', 'error'].map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`pill-tab ${statusFilter === status ? 'active' : ''}`}
                style={{ textTransform: 'capitalize' }}
              >
                {status}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onRefresh}
            className="btn btn-secondary btn-icon"
            title="Refresh document status"
            aria-label="Refresh document status"
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {actionError && (
        <div className="alert alert-error">
          <div className="flex items-center gap-2">
            <AlertCircle size={14} />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="btn btn-ghost btn-sm"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Documents Table */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {filteredDocs.length === 0 ? (
          <div className="empty-state">
            <FileText size={34} />
            <span>
              {searchTerm || statusFilter !== 'all'
                ? 'No documents match your search or status filter.'
                : 'No documents indexed in knowledge base yet.'}
            </span>
          </div>
        ) : (
          <div className="table-scroll" style={{ border: 'none', maxHeight: '520px' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Size</th>
                  <th>Pages</th>
                  <th>Chunks</th>
                  <th>Status</th>
                  <th>Uploaded</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredDocs.map((doc) => {
                  const ext = (doc.file_type || '').replace(/^\./, '') || 'DOC';
                  const statusClass =
                    doc.status === 'indexed'
                      ? 'badge-ok'
                      : doc.status === 'processing' || doc.status === 'pending'
                        ? 'badge-warn'
                        : 'badge-down';
                  const isBusy = actionInProgress === doc.id;

                  return (
                    <tr key={doc.id}>
                      <td>
                        <div className="flex items-center gap-3">
                          <div className="doc-type-badge">{ext}</div>
                          <div style={{ maxWidth: '340px', minWidth: 0 }}>
                            <div className="truncate" style={{ fontWeight: 600 }}>
                              {doc.original_name}
                            </div>
                            {doc.error_message && (
                              <div
                                className="truncate"
                                style={{ fontSize: '11px', color: '#fda4af' }}
                                title={doc.error_message}
                              >
                                {doc.error_message}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="text-secondary mono">
                        {((doc.file_size || 0) / 1024).toFixed(1)} KB
                      </td>
                      <td className="text-secondary mono">{doc.total_pages ?? 1}</td>
                      <td>
                        <span className="mono" style={{ fontWeight: 700, color: 'var(--accent-cyan)' }}>
                          {doc.total_chunks ?? 0}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${statusClass}`} style={{ textTransform: 'capitalize' }}>
                          {doc.status === 'indexed' && <CheckCircle2 size={11} />}
                          {(doc.status === 'processing' || doc.status === 'pending') && (
                            <Clock size={11} />
                          )}
                          {doc.status === 'error' && <AlertCircle size={11} />}
                          <span>{doc.status}</span>
                        </span>
                      </td>
                      <td className="text-secondary mono" style={{ fontSize: '11.5px' }}>
                        {doc.uploaded_at
                          ? new Date(doc.uploaded_at).toLocaleDateString([], {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })
                          : '—'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="flex items-center gap-1" style={{ justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            onClick={() => handleViewChunks(doc)}
                            className="btn btn-secondary btn-icon"
                            title="Inspect chunks"
                            aria-label={`Inspect chunks for ${doc.original_name}`}
                          >
                            <Eye size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReprocess(doc.id)}
                            disabled={isBusy}
                            className="btn btn-secondary btn-icon"
                            title="Reprocess document"
                            aria-label={`Reprocess ${doc.original_name}`}
                          >
                            <RefreshCw size={14} className={isBusy ? 'spin' : ''} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(doc.id, doc.original_name)}
                            disabled={isBusy}
                            className="btn btn-danger btn-icon"
                            title="Delete document"
                            aria-label={`Delete ${doc.original_name}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ChunkModal document={selectedDoc} onClose={() => setSelectedDoc(null)} />
    </div>
  );
}

export default DocumentsView;
