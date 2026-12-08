export type HostCount = 1 | 2 | 3;

const ROLES: Record<HostCount, readonly string[]> = {
  1: ['Narrator'],
  2: ['Teacher', 'Learner'],
  3: ['Teacher', 'Learner', 'Expert'],
};

export function hostRoles(hosts: HostCount): string[] {
  return [...ROLES[hosts]];
}
