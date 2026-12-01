import { useEffect, useRef, useState } from 'react'
import { X, Library } from 'lucide-react'
import { decodeHtmlEntities } from '../utils/decodeHtmlEntities'
import { displayUrl, formatSavedDate } from '../utils/bookmarkDisplay'
import { getBookmarkDomain } from '../utils/bookmarkFilters'
import { linkTargetProps } from '../utils/linkTarget'
import { formatSavedAgo } from '../utils/tagMap'

// Rows are added in chunks so a tag with hundreds of bookmarks still opens fast.
const CHUNK_SIZE = 50

const plural = (count) => `${count} bookmark${count === 1 ? '' : 's'}`

// The selected tag's bookmarks beside the Tag Map. The parent keys it by tag name, so
// switching tags starts a fresh list scrolled to the top.
export default function TagMapPanel({ tagName, bookmarks, linkTarget, onSelectTag, onClose, onShowInLibrary }) {
  const [shown, setShown] = useState(CHUNK_SIZE)
  // One clock reading per tag, so "saved 2 years ago" doesn't change on re-render.
  const [now] = useState(() => Date.now())
  const headingRef = useRef(null)
  const visible = bookmarks.slice(0, shown)
  const remaining = bookmarks.length - visible.length

  // Opening a tag (from the map or a chip, whose button is now gone) moves focus here.
  // Beside the map (wide screens) the page must not jump; below it, scrolling to the
  // panel is the point.
  useEffect(() => {
    const besideMap = window.matchMedia?.('(min-width: 1025px)').matches === true
    headingRef.current?.focus({ preventScroll: besideMap })
  }, [])

  return (
    <aside className="tag-map-panel" aria-labelledby="tag-map-panel-title">
      <div className="tag-map-panel-header">
        <div>
          <h2 id="tag-map-panel-title" ref={headingRef} tabIndex={-1}>{tagName}</h2>
          <p className="tag-map-panel-count">{plural(bookmarks.length)}, newest first</p>
        </div>
        <button type="button" className="tag-map-control" onClick={onClose} aria-label="Close bookmark list" title="Close">
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <button type="button" className="btn-secondary tag-map-library" onClick={() => onShowInLibrary(tagName)}>
        <Library size={16} aria-hidden="true" /> Show in library
      </button>

      <ul className="tag-map-bookmarks">
        {visible.map((bookmark) => {
          const title = decodeHtmlEntities(bookmark.title || '') || bookmark.url
          const domain = getBookmarkDomain(bookmark.url) || displayUrl(bookmark.url)
          const savedAgo = formatSavedAgo(bookmark.created_at, now)
          const otherTags = (bookmark.tags || []).filter((tag) => tag?.name && tag.name !== tagName)
          return (
            <li className="tag-map-bookmark" key={bookmark.id}>
              <span className="favicon-slot" aria-hidden="true">
                {bookmark.favicon_url && (
                  <img src={bookmark.favicon_url} alt="" className="favicon" loading="lazy" onError={(event) => { event.currentTarget.style.visibility = 'hidden' }} />
                )}
              </span>
              <div className="tag-map-bookmark-body">
                <a className="tag-map-bookmark-title" href={bookmark.url} {...linkTargetProps(linkTarget)}>{title}</a>
                <p className="tag-map-bookmark-meta">
                  {domain && <span>{domain}</span>}
                  {domain && savedAgo && <span aria-hidden="true"> · </span>}
                  {savedAgo && <time dateTime={bookmark.created_at} title={formatSavedDate(bookmark.created_at)}>{savedAgo}</time>}
                </p>
                {otherTags.length > 0 && (
                  <div className="tags">
                    {otherTags.map((tag) => (
                      <button
                        key={tag.id ?? tag.name}
                        type="button"
                        className="tag-stock"
                        onClick={() => onSelectTag(tag.name)}
                        title={`Show ${tag.name} on the map`}
                      >
                        {tag.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      {remaining > 0 && (
        <button type="button" className="btn-secondary tag-map-more" onClick={() => setShown((count) => count + CHUNK_SIZE)}>
          Show more ({Math.min(CHUNK_SIZE, remaining)} of {remaining} left)
        </button>
      )}
    </aside>
  )
}
