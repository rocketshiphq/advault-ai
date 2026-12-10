import test from 'node:test';
import assert from 'node:assert/strict';
import { displayCopy, hasProductTemplate } from '../ad-copy.mjs';

test('Meta catalogue placeholders are readable without inventing product text', () => {
  const raw = '{{product.custom_label_0}}🛍️ Grab Hot Deals {{ product.name }}';
  assert.equal(displayCopy(raw, 'meta'), '[Dynamic product text]🛍️ Grab Hot Deals [Dynamic product text]');
  assert.equal(hasProductTemplate(raw, 'meta'), true);
  assert.equal(displayCopy('Normal copy', 'meta'), 'Normal copy');
  assert.equal(hasProductTemplate('Normal copy', 'meta'), false);
});

test('literal templates from other platforms and unrelated Meta placeholders are preserved', () => {
  assert.equal(displayCopy('{{product.name}}', 'instagram'), '{{product.name}}');
  assert.equal(displayCopy('{{ordinary.example}}', 'meta'), '{{ordinary.example}}');
  assert.equal(displayCopy(null, 'meta'), '');
});
