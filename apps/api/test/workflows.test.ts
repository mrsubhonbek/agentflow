import { expect, test } from 'vitest';
import { descriptionLimit, nameLimit, parseWorkflow } from '@agentflow/shared';

test('normalizes text and accepts only user-editable fields', () => {
  expect(parseWorkflow({ name: '  Team digest ', description: ' One\nTwo ', id: 'provided' }))
    .toEqual({ name: 'Team digest', description: 'One\nTwo' });
  expect(parseWorkflow({ name: 'Brief' })).toEqual({ name: 'Brief', description: '' });
});

test('accepts both limits inclusively', () => {
  const input = { name: 'a'.repeat(nameLimit), description: 'd'.repeat(descriptionLimit) };
  expect(parseWorkflow(input)).toEqual(input);
});

test.each([
  null, {}, [], { name: 7 }, { name: ' \t ' }, { name: 'a\0b' },
  { name: 'a'.repeat(nameLimit + 1) }, { name: 'Brief', description: null },
  { name: 'Brief', description: 'a\0b' },
  { name: 'Brief', description: 'a'.repeat(descriptionLimit + 1) },
])('rejects invalid workflow input %#', input => {
  expect(parseWorkflow(input)).toHaveProperty('error');
});
