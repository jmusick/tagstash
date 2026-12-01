// Pure helpers for the Tag Map (issue #224): build the tag graph from the owner's
// already-loaded live bookmark list, list a tag's bookmarks, and size what's drawn.
// No DOM here, so tests/tag-map.test.mjs can cover it directly.

import { parseSavedDate } from './bookmarkDisplay.js'

// Locale-independent ordering, so the same library always yields the same node order
// (and with it the same seeded layout) on every browser.
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

const savedTime = (bookmark) => parseSavedDate(bookmark?.created_at)?.getTime() ?? null

const liveBookmarks = (bookmarks) => (
  Array.isArray(bookmarks) ? bookmarks.filter((bookmark) => bookmark && !bookmark.deleted_at) : []
)

// One bookmark's distinct tag names. Names are matched exactly (case-sensitive), so a
// legacy `Recipes` and `recipes` stay two tags, the same as on the Tags page.
const bookmarkTagNames = (bookmark) => {
  if (!Array.isArray(bookmark?.tags)) return []
  const names = new Set()
  for (const tag of bookmark.tags) {
    const name = typeof tag === 'string' ? tag : tag?.name
    if (typeof name === 'string' && name.trim()) names.add(name)
  }
  return [...names].sort(compareText)
}

const linkKey = (a, b) => `${a}\u0000${b}`

// Nodes: one per tag on a live bookmark, with its bookmark count and the newest save date
// among its bookmarks (`created_at` only; tag links have no timestamp). Untagged bookmarks
// add nothing. Links: one per pair of tags sharing at least one bookmark, weighted by how
// many they share. Nodes are ordered by count (largest first) then name, links by name pair.
export function buildTagGraph(bookmarks) {
  const nodesById = new Map()
  const linkWeights = new Map()

  for (const bookmark of liveBookmarks(bookmarks)) {
    const names = bookmarkTagNames(bookmark)
    const saved = savedTime(bookmark)
    for (const name of names) {
      const node = nodesById.get(name) || { id: name, name, count: 0, lastSavedAt: null }
      node.count += 1
      if (saved !== null && (node.lastSavedAt === null || saved > node.lastSavedAt)) node.lastSavedAt = saved
      nodesById.set(name, node)
    }
    // At most 50 tags per bookmark, so this is at most 1,225 pairs per bookmark.
    for (let i = 0; i < names.length; i += 1) {
      for (let j = i + 1; j < names.length; j += 1) {
        const key = linkKey(names[i], names[j])
        linkWeights.set(key, (linkWeights.get(key) || 0) + 1)
      }
    }
  }

  const nodes = [...nodesById.values()].sort((a, b) => b.count - a.count || compareText(a.name, b.name))
  const links = [...linkWeights.entries()]
    .map(([key, weight]) => {
      const [source, target] = key.split('\u0000')
      return { source, target, weight }
    })
    .sort((a, b) => compareText(a.source, b.source) || compareText(a.target, b.target))

  // Changes only when the drawn structure does, so an unchanged background refresh
  // doesn't reheat the layout.
  const signature = [
    nodes.map((node) => `${node.id}\u0001${node.count}`).join('\u0002'),
    links.map((link) => `${link.source}\u0001${link.target}\u0001${link.weight}`).join('\u0002'),
  ].join('\u0003')

  return { nodes, links, signature }
}

// Map of tag name -> Map of connected tag name -> shared bookmark count.
export function tagNeighbors(links) {
  const neighbors = new Map()
  const add = (from, to, weight) => {
    if (!neighbors.has(from)) neighbors.set(from, new Map())
    neighbors.get(from).set(to, weight)
  }
  for (const link of links || []) {
    const source = typeof link.source === 'object' ? link.source.id : link.source
    const target = typeof link.target === 'object' ? link.target.id : link.target
    add(source, target, link.weight)
    add(target, source, link.weight)
  }
  return neighbors
}

// A tag's live bookmarks, newest saved first; unknown dates last, then newest id first.
export function bookmarksForTag(bookmarks, tagName) {
  return liveBookmarks(bookmarks)
    .filter((bookmark) => bookmarkTagNames(bookmark).includes(tagName))
    .map((bookmark) => ({ bookmark, saved: savedTime(bookmark) }))
    .sort((a, b) => {
      if (a.saved !== b.saved) {
        if (a.saved === null) return 1
        if (b.saved === null) return -1
        return b.saved - a.saved
      }
      return (Number(b.bookmark.id) || 0) - (Number(a.bookmark.id) || 0)
    })
    .map(({ bookmark }) => bookmark)
}

const DAY_MS = 24 * 60 * 60 * 1000

// "saved today", "saved 3 days ago", "saved 2 weeks ago", "saved 5 months ago",
// "saved 2 years ago". A future date (clock skew) reads as today. '' when unknown.
export function formatSavedAgo(value, now = Date.now()) {
  const date = parseSavedDate(value)
  if (!date) return ''
  const days = Math.floor((now - date.getTime()) / DAY_MS)
  const ago = (amount, unit) => `saved ${amount} ${unit}${amount === 1 ? '' : 's'} ago`
  if (days < 1) return 'saved today'
  if (days === 1) return 'saved yesterday'
  if (days < 14) return ago(days, 'day')
  if (days < 60) return ago(Math.floor(days / 7), 'week')
  if (days < 365) return ago(Math.max(2, Math.floor(days / 30.44)), 'month')
  return ago(Math.floor(days / 365.25), 'year')
}

// Circle radius in map units: grows with the square root of the bookmark count (area
// tracks the count) and is capped so one huge tag can't swallow the map.
export function nodeRadius(count) {
  return Math.min(40, 5 + 2.2 * Math.sqrt(Math.max(1, Number(count) || 0)))
}

// Line width in map units: thicker for more shared bookmarks, on a log scale.
export function linkWidth(weight) {
  return Math.min(8, 0.75 + 1.25 * Math.log2(Math.max(1, Number(weight) || 0)))
}

// Tags whose names are always drawn: every tag on a small map, otherwise the largest
// tenth (at least 15). Smaller tags get their names as the user zooms in.
export function alwaysLabeledTags(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  if (list.length <= 30) return new Set(list.map((node) => node.id))
  const limit = Math.max(15, Math.ceil(list.length / 10))
  return new Set(
    [...list]
      .sort((a, b) => b.count - a.count || compareText(a.name, b.name))
      .slice(0, limit)
      .map((node) => node.id),
  )
}

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 4

export const clampZoom = (k) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k))

// The view ({ x, y, k }: screen offset from the canvas center, and scale) that fits every
// circle inside a width x height canvas with some padding. Never zooms in past 1.5.
export function fitView(nodes, width, height, padding = 32) {
  const placed = (nodes || []).filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y))
  if (!placed.length || width <= 0 || height <= 0) return { x: 0, y: 0, k: 1 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of placed) {
    const r = node.r ?? nodeRadius(node.count)
    minX = Math.min(minX, node.x - r)
    minY = Math.min(minY, node.y - r)
    maxX = Math.max(maxX, node.x + r)
    maxY = Math.max(maxY, node.y + r)
  }
  const availableWidth = Math.max(1, width - padding * 2)
  const availableHeight = Math.max(1, height - padding * 2)
  const k = clampZoom(Math.min(1.5, availableWidth / Math.max(1, maxX - minX), availableHeight / Math.max(1, maxY - minY)))
  return { x: -((minX + maxX) / 2) * k, y: -((minY + maxY) / 2) * k, k }
}
