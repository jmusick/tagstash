import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTagGraph,
  tagNeighbors,
  bookmarksForTag,
  formatSavedAgo,
  nodeRadius,
  linkWidth,
  alwaysLabeledTags,
  fitView,
  clampZoom,
  MIN_ZOOM,
  MAX_ZOOM,
  AGE_BUCKETS,
  ageBucket,
  parseColor,
  ageTintColors,
  surpriseWeight,
  pickSurpriseTag,
} from '../src/utils/tagMap.js';

const tags = (...names) => names.map((name, index) => ({ id: index + 1, name }));
const bookmark = (id, created_at, ...names) => ({ id, url: `https://example.com/${id}`, title: `B${id}`, created_at, tags: tags(...names) });

test('nodes count live bookmarks per tag and keep the newest save date', () => {
  const graph = buildTagGraph([
    bookmark(1, '2024-01-01 10:00:00', 'recipes', 'baking'),
    bookmark(2, '2025-06-01 10:00:00', 'recipes'),
    bookmark(3, '2026-01-01 10:00:00', 'recipes', 'baking'),
    { ...bookmark(4, '2026-11-01 10:00:00', 'recipes', 'trashonly'), deleted_at: '2026-11-02 10:00:00' },
    bookmark(5, '2026-01-01 10:00:00'),
  ]);
  assert.deepEqual(graph.nodes.map((node) => [node.name, node.count]), [['recipes', 3], ['baking', 2]]);
  const recipes = graph.nodes.find((node) => node.id === 'recipes');
  assert.equal(recipes.lastSavedAt, Date.parse('2026-01-01T10:00:00Z'));
  assert.deepEqual(graph.links, [{ source: 'baking', target: 'recipes', weight: 2 }]);
});

test('tags are matched case-sensitively and repeated names on one bookmark count once', () => {
  const graph = buildTagGraph([
    { id: 1, created_at: '2026-01-01 00:00:00', tags: [{ name: 'Recipes' }, { name: 'recipes' }, { name: 'recipes' }, { name: '' }, null] },
  ]);
  assert.deepEqual(graph.nodes.map((node) => [node.id, node.count]), [['Recipes', 1], ['recipes', 1]]);
  assert.deepEqual(graph.links, [{ source: 'Recipes', target: 'recipes', weight: 1 }]);
});

test('the graph is the same whatever order the bookmarks or tags arrive in', () => {
  const list = [
    bookmark(1, '2026-01-01 00:00:00', 'b', 'a', 'c'),
    bookmark(2, '2026-01-02 00:00:00', 'c', 'd'),
    bookmark(3, '2026-01-03 00:00:00', 'a', 'd'),
  ];
  const shuffled = [list[2], { ...list[0], tags: [...list[0].tags].reverse() }, list[1]];
  const one = buildTagGraph(list);
  const two = buildTagGraph(shuffled);
  assert.deepEqual(one.nodes.map((node) => node.id), two.nodes.map((node) => node.id));
  assert.deepEqual(one.links, two.links);
  assert.equal(one.signature, two.signature);
  // Larger tags come first; ties sort by name.
  assert.deepEqual(one.nodes.map((node) => node.id), ['a', 'c', 'd', 'b']);
});

test('the signature changes with counts and lines but not with save dates alone', () => {
  const base = buildTagGraph([bookmark(1, '2026-01-01 00:00:00', 'a', 'b')]);
  const newerDate = buildTagGraph([bookmark(1, '2026-02-01 00:00:00', 'a', 'b')]);
  const moreBookmarks = buildTagGraph([bookmark(1, '2026-01-01 00:00:00', 'a', 'b'), bookmark(2, '2026-01-01 00:00:00', 'a')]);
  const isolated = buildTagGraph([bookmark(1, '2026-01-01 00:00:00', 'a'), bookmark(2, '2026-01-01 00:00:00', 'b')]);
  assert.equal(base.signature, newerDate.signature);
  assert.notEqual(base.signature, moreBookmarks.signature);
  assert.notEqual(base.signature, isolated.signature);
  assert.equal(isolated.links.length, 0);
});

test('empty and malformed input gives an empty graph', () => {
  for (const input of [undefined, null, [], [{}], [{ tags: 'a' }]]) {
    const graph = buildTagGraph(input);
    assert.deepEqual(graph.nodes, []);
    assert.deepEqual(graph.links, []);
  }
});

test('neighbors are symmetric and carry the shared count, for id or object ends', () => {
  const neighbors = tagNeighbors([
    { source: 'a', target: 'b', weight: 3 },
    { source: { id: 'b' }, target: { id: 'c' }, weight: 1 },
  ]);
  assert.equal(neighbors.get('a').get('b'), 3);
  assert.equal(neighbors.get('b').get('a'), 3);
  assert.equal(neighbors.get('c').get('b'), 1);
  assert.equal(neighbors.has('d'), false);
});

test("a tag's bookmarks are live only, newest first, unknown dates last", () => {
  const list = [
    bookmark(1, '2024-01-01 00:00:00', 'x'),
    bookmark(2, '2026-01-01 00:00:00', 'x', 'y'),
    bookmark(3, 'not a date', 'x'),
    bookmark(4, '2025-01-01 00:00:00', 'y'),
    { ...bookmark(5, '2026-06-01 00:00:00', 'x'), deleted_at: '2026-06-02 00:00:00' },
    bookmark(6, '2026-01-01 00:00:00', 'x'),
    bookmark(7, '2026-01-01 00:00:00', 'X'),
  ];
  assert.deepEqual(bookmarksForTag(list, 'x').map((item) => item.id), [6, 2, 1, 3]);
  assert.deepEqual(bookmarksForTag(list, 'missing'), []);
});

test('saved dates read as relative phrases', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  assert.equal(formatSavedAgo('2026-11-30 08:00:00', now), 'saved today');
  assert.equal(formatSavedAgo('2026-12-02 08:00:00', now), 'saved today');
  assert.equal(formatSavedAgo('2026-11-29 08:00:00', now), 'saved yesterday');
  assert.equal(formatSavedAgo('2026-11-25 12:00:00', now), 'saved 5 days ago');
  assert.equal(formatSavedAgo('2026-11-09 12:00:00', now), 'saved 3 weeks ago');
  assert.equal(formatSavedAgo('2026-08-30 12:00:00', now), 'saved 3 months ago');
  assert.equal(formatSavedAgo('2025-11-20 12:00:00', now), 'saved 1 year ago');
  assert.equal(formatSavedAgo('2024-06-01T00:00:00Z', now), 'saved 2 years ago');
  assert.equal(formatSavedAgo('nonsense', now), '');
  assert.equal(formatSavedAgo(null, now), '');
});

test('circles and lines grow with their counts and stay capped', () => {
  assert.ok(nodeRadius(1) < nodeRadius(10));
  assert.ok(nodeRadius(10) < nodeRadius(100));
  assert.equal(nodeRadius(100000), 40);
  assert.equal(nodeRadius(0), nodeRadius(1));
  assert.ok(linkWidth(1) < linkWidth(2));
  assert.ok(linkWidth(2) < linkWidth(20));
  assert.equal(linkWidth(1e9), 8);
});

test('small maps label every tag; large maps label the biggest tenth (at least 15)', () => {
  const nodes = (count) => Array.from({ length: count }, (_, index) => ({ id: `t${String(index).padStart(3, '0')}`, name: `t${String(index).padStart(3, '0')}`, count: count - index }));
  assert.equal(alwaysLabeledTags(nodes(30)).size, 30);
  const forty = alwaysLabeledTags(nodes(40));
  assert.equal(forty.size, 15);
  assert.ok(forty.has('t000'));
  assert.ok(!forty.has('t039'));
  assert.equal(alwaysLabeledTags(nodes(400)).size, 40);
  assert.equal(alwaysLabeledTags(undefined).size, 0);
});

test('fitting centers the circles and keeps them inside the canvas', () => {
  const placed = [
    { x: -100, y: 0, r: 10 },
    { x: 300, y: 200, r: 10 },
  ];
  const view = fitView(placed, 800, 600, 20);
  for (const node of placed) {
    const sx = 400 + view.x + node.x * view.k;
    const sy = 300 + view.y + node.y * view.k;
    assert.ok(sx - node.r * view.k >= 19.9 && sx + node.r * view.k <= 780.1, `x ${sx}`);
    assert.ok(sy - node.r * view.k >= 19.9 && sy + node.r * view.k <= 580.1, `y ${sy}`);
  }
  // A single small circle is not blown up past 1.5x.
  assert.equal(fitView([{ x: 0, y: 0, r: 5 }], 800, 600).k, 1.5);
  assert.deepEqual(fitView([], 800, 600), { x: 0, y: 0, k: 1 });
  assert.equal(clampZoom(0), MIN_ZOOM);
  assert.equal(clampZoom(100), MAX_ZOOM);
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-30T12:00:00Z');

test('age buckets run from the past month to over two years, unknown dates oldest', () => {
  assert.equal(AGE_BUCKETS.length, 4);
  assert.equal(ageBucket(NOW, NOW), 0);
  assert.equal(ageBucket(NOW - 29 * DAY, NOW), 0);
  assert.equal(ageBucket(NOW - 31 * DAY, NOW), 1);
  assert.equal(ageBucket(NOW - 200 * DAY, NOW), 2);
  assert.equal(ageBucket(NOW - 800 * DAY, NOW), 3);
  assert.equal(ageBucket(NOW + 5 * DAY, NOW), 0, 'a future date (clock skew) is fresh');
  assert.equal(ageBucket(null, NOW), 3);
});

test("a tag's age follows its newest bookmark's save date, not when it was tagged", () => {
  const graph = buildTagGraph([
    { ...bookmark(1, '2023-01-01 00:00:00', 'old', 'mixed'), updated_at: '2026-11-29 00:00:00' },
    bookmark(2, '2026-11-20 00:00:00', 'mixed'),
  ]);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  assert.equal(ageBucket(byId.get('old').lastSavedAt, NOW), 3);
  assert.equal(ageBucket(byId.get('mixed').lastSavedAt, NOW), 0);
});

test('colors parse from hex and rgb() and tint evenly from fresh to faded', () => {
  assert.deepEqual(parseColor('#6d45ff'), [109, 69, 255]);
  assert.deepEqual(parseColor(' #fff '), [255, 255, 255]);
  assert.deepEqual(parseColor('rgba(28, 24, 48, 0.5)'), [28, 24, 48]);
  assert.equal(parseColor('color-mix(in srgb, red, blue)'), null);
  assert.deepEqual(ageTintColors('#000000', '#ffffff'), ['#000000', '#555555', '#aaaaaa', '#ffffff']);
  // Unparseable theme values still give a fresh half and a faded half.
  assert.deepEqual(ageTintColors('red', 'gray'), ['red', 'red', 'gray', 'gray']);
});

test('surprise weights favor older and smaller tags but never reach zero', () => {
  const fresh = { id: 'fresh', count: 100, lastSavedAt: NOW };
  const old = { id: 'old', count: 1, lastSavedAt: NOW - 900 * DAY };
  assert.ok(surpriseWeight(old, NOW) > surpriseWeight(fresh, NOW) * 100);
  assert.ok(surpriseWeight(fresh, NOW) > 0);
  assert.ok(surpriseWeight({ id: 'big-old', count: 50, lastSavedAt: NOW - 900 * DAY }, NOW) < surpriseWeight(old, NOW));
  assert.ok(surpriseWeight({ id: 'unknown', count: 1, lastSavedAt: null }, NOW) > surpriseWeight({ id: 'new', count: 1, lastSavedAt: NOW }, NOW));
});

test('surprise picks by weight, can land on any tag, and skips the open tag', () => {
  const nodes = [
    { id: 'fresh', count: 4, lastSavedAt: NOW },
    { id: 'old', count: 1, lastSavedAt: NOW - 700 * DAY },
  ];
  assert.equal(pickSurpriseTag(nodes, { now: NOW, random: () => 0 }), 'fresh');
  assert.equal(pickSurpriseTag(nodes, { now: NOW, random: () => 0.999999 }), 'old');
  assert.equal(pickSurpriseTag(nodes, { now: NOW, random: () => 0.5 }), 'old', 'the old tag holds most of the weight');
  assert.equal(pickSurpriseTag(nodes, { now: NOW, random: () => 0.999999, exclude: 'old' }), 'fresh');
  assert.equal(pickSurpriseTag([nodes[0]], { now: NOW, random: () => 0.5, exclude: 'fresh' }), 'fresh', 'a lone tag can still come up');
  assert.equal(pickSurpriseTag([], { now: NOW }), null);
  const counts = { fresh: 0, old: 0 };
  let seed = 1;
  const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < 2000; i += 1) counts[pickSurpriseTag(nodes, { now: NOW, random })] += 1;
  assert.ok(counts.fresh > 0 && counts.old > counts.fresh * 5, JSON.stringify(counts));
});
