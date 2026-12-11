import { defineConfig } from 'vitest/config';

// Windows: a lower-case drive letter in the working directory ("c:\…") makes Vitest load
// two copies of its runner. Normalising the root avoids "failed to find the runner".
const root = process.cwd().replace(/^[a-z]:/, (driveLetter) => driveLetter.toUpperCase());

export default defineConfig({
  root,
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
  },
});
