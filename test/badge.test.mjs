import assert from 'node:assert/strict';
import {test} from 'node:test';
import {badge} from '../extension/badge.js';

test('rounds counts above 999', () => {
    assert.equal(badge(999, false), '999');
    assert.equal(badge(1000, false), '999+');
    assert.equal(badge(41924, true), '999+ !');
});

test('shows no number when nothing is unread', () => {
    assert.equal(badge(0, false), '');
    assert.equal(badge(0, true), ' !');
});
