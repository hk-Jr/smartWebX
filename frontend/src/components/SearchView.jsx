import React, { useState } from 'react';
import { Search, FileText, AlertCircle } from 'lucide-react';
import { api } from '../services/api.js';
import { CitationModal } from './CitationModal.jsx';

export function SearchView({ documents }) {
  const [query, setQuery] = useState('');
  const [topK, setTopK] = useState(5);
  const [threshold, setThreshold] = useState(0.0);
  const [selectedDocId, setSelectedDocId] = useState('all');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [inspectCitation, setInspectCitation] = useState(null);

  const safeDocs = Array.isArray(documents) ? documents : [];

  const handleSearch = async (e) => {
    if (e) e.preventDefault();
    if (!query.trim() || loading) return;

    setLoading(true);
    setSearched(true);
    setSearchError(null);
    try {
      const docIds = selectedDocId === 'all' ? undefined : [selectedDocId];
      const res = await api.search({
        query: query.trim(),
        top_k: topK,
        similarity_threshold: threshold,
        document_ids: docIds,
      });
      setResults(Array.isArray(res?.results) ? res.results : []);
    } catch (err) {
      setSearchError(err?.message || 'Vector search failed');
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="knowledge-container">
      {/* Search Explorer Header & Controls */}
      <section className="card search-card">
        <div className="card-header" style={{ marginBottom: '12px' }}>
          <div>
            <h2 className="card-title">Semantic Similarity Explorer</h2>
            <p className="card-subtitle" style={{ marginBottom: 0 }}>
              Query your indexed ChromaDB vector store directly to inspect similarity metrics and chunk relevancy.
            </p>
          </div>
        </div>

        <form onSubmit={handleSearch} className="form-row">
          <div className="search-input-wrap" style={{ maxWidth: 'none' }}>
            <Search size={15} className="search-icon" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Enter search query or keywords to test vector retrieval..."
              className="input"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="btn btn-primary"
          >
            {loading ? 'Searching...' : 'Explore Vectors'}
          </button>
        </form>

        <div className="search-sliders">
          <div className="form-group">
            <div className="form-label">
              <span>Top-K Results</span>
              <span className="mono" style={{ color: 'var(--accent-cyan)' }}>{topK}</span>
            </div>
            <input
              type="range"
              min="1"
              max="15"
              value={topK}
              onChange={(e) => setTopK(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="form-group">
            <div className="form-label">
              <span>Similarity Threshold</span>
              <span className="mono" style={{ color: 'var(--accent-cyan)' }}>
                {Math.round(threshold * 100)}%
              </span>
            </div>
            <input
              type="range"
              min="0"
              max="0.9"
              step="0.05"
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="form-group">
            <label htmlFor="search-doc-scope" className="form-label">
              Document Scope
            </label>
            <select
              id="search-doc-scope"
              value={selectedDocId}
              onChange={(e) => setSelectedDocId(e.target.value)}
              className="select"
            >
              <option value="all">All Documents ({safeDocs.length})</option>
              {safeDocs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.original_name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Results Area */}
      <section className="search-card flex-col gap-3">
        <div className="flex items-center justify-between text-secondary" style={{ fontSize: '12.5px' }}>
          <span>Search Results {searched ? `(${results.length} chunks retrieved)` : ''}</span>
        </div>

        {searchError && (
          <div className="alert alert-error">
            <div className="flex items-center gap-2">
              <AlertCircle size={14} />
              <span>{searchError}</span>
            </div>
          </div>
        )}

        {loading ? (
          <div className="card empty-state">
            <div className="spinner" role="status" />
            <span>Scanning ChromaDB vector space...</span>
          </div>
        ) : searched && results.length === 0 && !searchError ? (
          <div className="card empty-state">
            <span>No chunks met the similarity threshold. Try lowering the threshold slider.</span>
          </div>
        ) : (
          <div className="search-results">
            {results.map((r, i) => (
              <div key={`${r.document_id || 'doc'}_${r.chunk_index ?? i}_${i}`} className="search-result-card">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap" style={{ fontSize: '12.5px' }}>
                    <FileText size={15} style={{ color: 'var(--accent-cyan)' }} />
                    <span style={{ fontWeight: 700 }}>{r.document_name}</span>
                    <span className="text-secondary">• Page {r.page_number ?? 1}</span>
                    <span className="text-secondary mono">• Chunk #{r.chunk_index ?? 0}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="badge badge-ok">
                      {Math.round((r.similarity_score || 0) * 100)}% Match
                    </span>
                    <button
                      type="button"
                      onClick={() => setInspectCitation(r)}
                      className="btn btn-secondary btn-sm"
                    >
                      Inspect Full
                    </button>
                  </div>
                </div>

                <div className="code-block">{r.content_snippet}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <CitationModal
        citation={inspectCitation}
        onClose={() => setInspectCitation(null)}
      />
    </div>
  );
}

export default SearchView;
