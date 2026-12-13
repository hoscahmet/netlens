import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, pattern } from '../src/analyze.js';

const r = (id, start, extra = {}) => ({ id, method: 'GET', url: 'https://api.x.com/me', start, duration: 50, status: 200, ...extra });

test('pattern replaces ids', () => {
  assert.equal(pattern('/users/42/posts/3f2b1c9e-0000-4000-8000-123456789abc'), '/users/:id/posts/:id');
  assert.equal(pattern('/v1/me'), '/v1/me');
});

test('flags duplicates only inside the window', () => {
  const { flags, stats } = analyze([r('a', 0), r('b', 500), r('c', 5000)]);
  assert.deepEqual(flags.get('b'), ['duplicate']);
  assert.deepEqual(flags.get('c'), []);
  assert.equal(stats.dups, 1);
});

test('same URL with different body is not a duplicate', () => {
  const { flags } = analyze([r('a', 0, { method: 'POST', reqBody: '1' }), r('b', 10, { method: 'POST', reqBody: '2' })]);
  assert.deepEqual(flags.get('b'), []);
});

test('detects N+1 bursts, errors, slow', () => {
  const reqs = [1, 2, 3, 4, 5].map((n) => r(`u${n}`, n * 10, { url: `https://api.x.com/users/${n}` }));
  reqs.push(r('e', 0, { url: 'https://api.x.com/boom', status: 500 }), r('s', 0, { url: 'https://api.x.com/slow', duration: 3500 }));
  const { flags, issues, endpoints } = analyze(reqs);
  assert.ok(flags.get('u1').includes('burst'));
  assert.deepEqual(flags.get('e'), ['server-error']);
  assert.deepEqual(flags.get('s'), ['very-slow']);
  assert.equal(endpoints[0].key, 'GET api.x.com/users/:id');
  assert.deepEqual(issues.map((i) => i.kind).sort(), ['burst', 'errors', 'slow']);
});

test('canceled requests are not errors', () => {
  const { flags, stats } = analyze([r('a', 0, { error: 'Aborted', status: undefined }), r('b', 0, { url: 'https://x/y', error: 'Network error', status: undefined })]);
  assert.deepEqual(flags.get('a'), ['aborted']);
  assert.deepEqual(flags.get('b'), ['error']);
  assert.equal(stats.errors, 1);
});

test('records without a url are skipped, not a crash', () => {
  const { stats } = analyze([r('a', 0), { id: 'orphan', status: 200, duration: 5 }]);
  assert.equal(stats.total, 1);
});

test('canceled long-polls are not slow and stay out of the average', () => {
  const { flags, stats } = analyze([r('a', 0, { error: 'Aborted', status: undefined, duration: 75000 }), r('b', 0, { url: 'https://x/z', duration: 100 })]);
  assert.deepEqual(flags.get('a'), ['aborted']);
  assert.equal(stats.slow, 0);
  assert.equal(stats.avg, 100);
});

test('groups requests by screen', () => {
  const { screens } = analyze([r('a', 0, { screen: 'home' }), r('b', 10, { screen: 'home', url: 'https://api.x.com/feed' }), r('c', 5000, { screen: 'wallet' }), r('d', 6000)]);
  assert.deepEqual(screens.map((s) => [s.screen, s.count]), [['home', 2], ['wallet', 1], ['(unknown)', 1]]);
  assert.equal(screens[0].endpoints['GET api.x.com/feed'], 1);
});
