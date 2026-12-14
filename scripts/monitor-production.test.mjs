import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceIncidents, appAssets } from './monitor-production.mjs';

describe('appAssets', () => {
  it('reads JS and CSS paths from the app shell', () => {
    const html = '<script src="/app/assets/index-Ab12Cd.js"></script><link href="/app/assets/index-Ef34Gh.css" />';
    assert.deepEqual(appAssets(html), {
      js: '/app/assets/index-Ab12Cd.js',
      css: '/app/assets/index-Ef34Gh.css',
    });
  });

  it('rejects a broken shell', () => {
    assert.throws(() => appAssets('<html></html>'), /JS или CSS/);
  });
});

describe('advanceIncidents', () => {
  it('opens only after two consecutive failures', () => {
    const first = advanceIncidents({}, { api: 'API не подтвердил доступность базы', app: null });
    assert.equal(first.next.api.open, false);
    assert.deepEqual(first.opened, []);

    const second = advanceIncidents(first.next, { api: 'API не подтвердил доступность базы', app: null });
    assert.equal(second.next.api.open, true);
    assert.deepEqual(second.opened, ['api']);
  });

  it('notifies recovery when a check becomes green again', () => {
    const previous = { calendar: { failures: 2, open: true, detail: 'old' } };
    const result = advanceIncidents(previous, { calendar: null });
    assert.equal(result.next.calendar, undefined);
    assert.deepEqual(result.recovered, ['calendar']);
  });

  it('clears a one-off blip without opening an incident', () => {
    const previous = { push: { failures: 1, open: false, detail: 'blip' } };
    const result = advanceIncidents(previous, { push: null });
    assert.equal(result.next.push, undefined);
    assert.deepEqual(result.opened, []);
    assert.deepEqual(result.recovered, []);
  });
});
