import React, { useState } from 'react';
import {
  FileText,
  CheckCircle2,
  AlertCircle,
  MessageSquare,
  Layers,
  UploadCloud,
  ArrowRight,
  Sparkles,
  Zap,
} from 'lucide-react';
import { api } from '../services/api.js';

export function DashboardView({ stats, loading, onNavigate, onUploadSuccess }) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [dragActive, setDragActive] = useState(false);

  const uploadFiles = async (fileList) => {
    if (!fileList || fileList.length === 0 || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      await api.uploadDocuments(Array.from(fileList));
      if (onUploadSuccess) {
        await onUploadSuccess();
      }
    } catch (err) {
      setUploadError(err?.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      uploadFiles(files);
      e.target.value = '';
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
      uploadFiles(e.dataTransfer.files);
    }
  };

  if (loading || !stats) {
    return (
      <div className="knowledge-container">
        <div className="card empty-state" style={{ minHeight: '260px', justifyContent: 'center' }}>
          <div className="spinner" role="status" aria-label="Loading dashboard metrics" />
          <span>Loading knowledge base analytics...</span>
        </div>
      </div>
    );
  }

  const recentDocuments = Array.isArray(stats.recent_documents) ? stats.recent_documents : [];
  const recentActivity = Array.isArray(stats.recent_activity) ? stats.recent_activity : [];

  return (
    <div className="knowledge-container">
      {/* Welcome Banner */}
      <section className="hero-banner">
        <div>
          <span className="badge badge-info">
            <Sparkles size={12} />
            <span>AI Knowledge Engine Active</span>
          </span>
        </div>
        <h2 style={{ fontSize: '24px', fontWeight: 700, color: '#f8fafc' }}>
          Intelligent Document Retrieval &amp; Question Answering
        </h2>
        <p className="text-secondary" style={{ maxWidth: '680px', margin: 0, fontSize: '13.5px', lineHeight: 1.6 }}>
          Upload PDF, DOCX, TXT, and Markdown files to build your semantic knowledge base. Ask questions grounded in your private enterprise documentation with exact source citations.
        </p>
        <div className="hero-actions">
          <button
            type="button"
            onClick={() => onNavigate('chat')}
            className="btn btn-primary"
          >
            <span>Ask a Question</span>
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('documents')}
            className="btn btn-secondary"
          >
            <span>Manage Documents</span>
          </button>
        </div>
      </section>

      {/* KPI Metric Cards */}
      <section className="kpi-grid">
        <div className="kpi-card">
          <div className="flex items-center justify-between">
            <span className="metric-label">Total Documents</span>
            <div className="kpi-icon-box">
              <FileText size={17} />
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="kpi-value">{stats.total_documents ?? 0}</span>
            <span className="badge badge-ok">
              <CheckCircle2 size={12} />
              <span>{stats.processed_documents ?? 0} Indexed</span>
            </span>
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between">
            <span className="metric-label">Vector Chunks</span>
            <div
              className="kpi-icon-box"
              style={{
                background: 'rgba(167, 139, 250, 0.14)',
                color: '#c4b5fd',
                borderColor: 'rgba(167, 139, 250, 0.3)',
              }}
            >
              <Layers size={17} />
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="kpi-value">{stats.total_chunks ?? 0}</span>
            <span className="text-secondary" style={{ fontSize: '12px' }}>In ChromaDB</span>
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between">
            <span className="metric-label">Questions Asked</span>
            <div
              className="kpi-icon-box"
              style={{
                background: 'rgba(16, 185, 129, 0.14)',
                color: 'var(--accent-emerald)',
                borderColor: 'rgba(52, 211, 153, 0.3)',
              }}
            >
              <MessageSquare size={17} />
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="kpi-value">{stats.total_questions_asked ?? 0}</span>
            <span className="text-secondary" style={{ fontSize: '12px' }}>
              {stats.total_conversations ?? 0} Sessions
            </span>
          </div>
        </div>

        <div className="kpi-card">
          <div className="flex items-center justify-between">
            <span className="metric-label">Pipeline Status</span>
            <div
              className="kpi-icon-box"
              style={{
                background: 'rgba(245, 158, 11, 0.14)',
                color: '#fbbf24',
                borderColor: 'rgba(245, 158, 11, 0.32)',
              }}
            >
              <Zap size={17} />
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span style={{ fontSize: '16px', fontWeight: 700, color: 'var(--accent-emerald)' }}>
              100% Operational
            </span>
            <span className="text-secondary" style={{ fontSize: '12px' }}>Live Indexing</span>
          </div>
        </div>
      </section>

      {/* Main Split: Recent Documents + Quick Upload & Activity */}
      <section className="dashboard-split">
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Recent Documents</h3>
              <div className="card-subtitle">Latest files indexed into ChromaDB knowledge base</div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('documents')}
              className="btn btn-ghost btn-sm"
              style={{ color: 'var(--accent-cyan)' }}
            >
              <span>View All</span>
              <ArrowRight size={13} />
            </button>
          </div>

          {recentDocuments.length === 0 ? (
            <div className="empty-state">
              <FileText size={32} />
              <span>No documents uploaded yet.</span>
            </div>
          ) : (
            <div>
              {recentDocuments.map((doc) => {
                const ext = (doc.file_type || '').replace(/^\./, '') || 'DOC';
                const statusBadgeClass =
                  doc.status === 'indexed'
                    ? 'badge-ok'
                    : doc.status === 'processing' || doc.status === 'pending'
                      ? 'badge-warn'
                      : 'badge-down';
                const pageCount = doc.total_pages ?? 1;

                return (
                  <div key={doc.id} className="doc-row">
                    <div className="flex items-center gap-3" style={{ minWidth: 0, flex: 1 }}>
                      <div className="doc-type-badge">{ext}</div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="truncate" style={{ fontWeight: 600, fontSize: '13px' }}>
                          {doc.original_name}
                        </div>
                        <div className="text-secondary" style={{ fontSize: '11.5px' }}>
                          {((doc.file_size || 0) / 1024).toFixed(1)} KB • {pageCount}{' '}
                          {pageCount === 1 ? 'page' : 'pages'} • {doc.total_chunks ?? 0} chunks
                        </div>
                      </div>
                    </div>
                    <span className={`badge ${statusBadgeClass}`} style={{ textTransform: 'capitalize' }}>
                      {doc.status}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex-col gap-4">
          {/* Quick Drag & Drop Upload */}
          <div className="card">
            <div className="card-header" style={{ marginBottom: '12px' }}>
              <div>
                <h3 className="card-title">Quick Ingestion</h3>
                <div className="card-subtitle">
                  Upload files for automated chunking &amp; vector indexing
                </div>
              </div>
            </div>

            <label
              className={`dropzone ${dragActive ? 'active' : ''}`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <UploadCloud size={32} style={{ color: 'var(--accent-cyan)' }} />
              <span style={{ fontWeight: 600, fontSize: '13px' }}>
                {uploading ? 'Processing & Indexing...' : 'Drag & drop or click to upload'}
              </span>
              <span className="text-muted" style={{ fontSize: '11.5px' }}>
                Supports PDF, DOCX, TXT, MD (multi-file supported)
              </span>
              <input
                type="file"
                multiple
                accept=".pdf,.docx,.txt,.md"
                onChange={handleFileChange}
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
              </div>
            )}
          </div>

          {/* Recent Activity */}
          <div className="card">
            <div className="card-header" style={{ marginBottom: '12px' }}>
              <h3 className="card-title">Recent Activity</h3>
            </div>
            {recentActivity.length === 0 ? (
              <div className="text-muted" style={{ fontSize: '12.5px' }}>
                No activity logged yet.
              </div>
            ) : (
              <div className="activity-list">
                {recentActivity.slice(0, 5).map((act) => (
                  <div key={act.id} className="activity-item">
                    <div
                      className="kpi-icon-box"
                      style={{ width: '26px', height: '26px', borderRadius: '6px', flexShrink: 0 }}
                    >
                      {act.type === 'document_upload' ? (
                        <FileText size={13} />
                      ) : (
                        <MessageSquare size={13} />
                      )}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="truncate" style={{ fontWeight: 500, fontSize: '12.5px' }}>
                        {act.title}
                      </div>
                      <div className="text-muted mono" style={{ fontSize: '10.5px', marginTop: '2px' }}>
                        {act.timestamp
                          ? new Date(act.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '—'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

export default DashboardView;
