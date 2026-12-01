import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { bookmarksAPI } from '../api/api'
import { buildTagGraph, bookmarksForTag } from '../utils/tagMap'
import { useDocumentMeta } from '../utils/useDocumentMeta'
import TagMapCanvas from './TagMapCanvas'
import TagMapPanel from './TagMapPanel'
import './TagMapPage.css'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia?.(REDUCED_MOTION_QUERY).matches === true)
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION_QUERY)
    if (!query) return undefined
    const update = () => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced
}

// The Tag Map (issue #224): the owner's tags as a graph, built in the browser from the
// live bookmark list App already holds (private bookmarks included, trash excluded).
// Favorite status is the only thing read from the tag list.
export default function TagMapPage({ bookmarks, loading, loadError, refreshing, onRefresh, linkTarget, onShowInLibrary }) {
  useDocumentMeta({ title: 'Tag Map - Tagstash', path: '/map', noindex: true })
  const reducedMotion = usePrefersReducedMotion()
  const graph = useMemo(() => buildTagGraph(bookmarks), [bookmarks])
  const [favorites, setFavorites] = useState(() => new Set())
  const [selectedName, setSelectedName] = useState(null)
  const [centerRequest, setCenterRequest] = useState(null)

  // Re-read favorites whenever the library is refreshed, like the library's tag rack.
  useEffect(() => {
    let cancelled = false
    bookmarksAPI.getAllTags()
      .then((response) => {
        if (cancelled) return
        const tags = response.data?.tags || []
        setFavorites(new Set(tags.filter((tag) => Number(tag.is_favorite)).map((tag) => tag.name)))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [bookmarks])

  // A tag that disappears on refresh (merged, renamed, deleted) closes the panel for
  // good, so it doesn't pop open again if a tag of that name comes back later.
  const selected = selectedName && graph.nodes.some((node) => node.id === selectedName) ? selectedName : null
  if (selectedName && !selected) setSelectedName(null)
  const selectedBookmarks = useMemo(() => (selected ? bookmarksForTag(bookmarks, selected) : []), [bookmarks, selected])

  const selectFromChip = (name) => {
    setSelectedName(name)
    setCenterRequest((previous) => ({ name, seq: (previous?.seq || 0) + 1 }))
  }

  let content
  if (loading && !bookmarks.length) {
    content = <p className="loading-message">Loading your tags…</p>
  } else if (loadError && !bookmarks.length) {
    content = (
      <div className="empty-state" role="alert">
        <p>Could not load your bookmarks.</p>
        <button type="button" className="btn-secondary" onClick={onRefresh} disabled={refreshing}>Try again</button>
      </div>
    )
  } else if (graph.nodes.length < 2) {
    content = (
      <div className="empty-state">
        <h2>Not enough tags for a map yet</h2>
        <p>The Tag Map draws your tags and how they connect, so it needs bookmarks with at least two different tags. Add tags to a few bookmarks, then come back.</p>
        <Link to="/">Back to your bookmarks</Link>
      </div>
    )
  } else {
    content = (
      <>
        {loadError && <p className="bulk-error" role="alert">Could not refresh your bookmarks. The map shows the last list that loaded.</p>}
        <div className={`tag-map-layout ${selected ? 'has-panel' : ''}`}>
          <TagMapCanvas
            graph={graph}
            favorites={favorites}
            selected={selected}
            onSelect={setSelectedName}
            centerRequest={centerRequest}
            reducedMotion={reducedMotion}
          />
          {selected && (
            <TagMapPanel
              key={selected}
              tagName={selected}
              bookmarks={selectedBookmarks}
              linkTarget={linkTarget}
              onSelectTag={selectFromChip}
              onClose={() => setSelectedName(null)}
              onShowInLibrary={onShowInLibrary}
            />
          )}
        </div>
      </>
    )
  }

  return (
    <div className="tag-map-page">
      <div className="tag-map-heading">
        <h1>Tag Map</h1>
        <button type="button" className="btn-secondary" onClick={onRefresh} disabled={refreshing || loading}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh map
        </button>
      </div>
      <p className="tag-map-intro">Each circle is a tag, sized by how many bookmarks have it. Lines join tags used on the same bookmarks, thicker when they share more. Select a tag to see its bookmarks. Drag to move around, and scroll or pinch to zoom.</p>
      {content}
    </div>
  )
}
