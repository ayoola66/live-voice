// Check the entire proposal, so the fix and its test may be in separate commits.
import { $ } from 'bun';
import assert from 'node:assert/strict';
const base = process.env.REGRESSION_BASE;
if (base && !/^0+$/.test(base)) {
  assert.match(base, /^[a-f0-9]{40}$/);
  const paths = (await $`git diff --name-only -z ${base} HEAD`.text()).split('\0');
  if (paths.some(path => /^(src\/|public\/|lib\/|server\.js$|start-)/.test(path))) {
    const tests = (await $`git diff --diff-filter=AM --name-only -z ${base} HEAD`.text()).split('\0');
    assert(tests.some(path => /^(test\/.+\.test\.m?js|qa\/(checks\.ts|endurance\.ts|replays\.json))$/.test(path)),
      'Runtime changes require regression coverage in test/ or qa/. Include the failing scenario in this proposal.');
  }
}
