import { expect, it } from 'vitest';
import { hostRoles } from '../src/hosts.js';

it('returns roles in order', () => {
  expect(hostRoles(1)).toEqual(['Narrator']);
  expect(hostRoles(2)).toEqual(['Teacher', 'Learner']);
  expect(hostRoles(3)).toEqual(['Teacher', 'Learner', 'Expert']);
});
