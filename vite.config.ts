import { defineConfig } from 'vitest/config'

export default defineConfig({
    // Relative base so the build works from any static host path, including GitHub Pages.
    base: './',
    worker: { format: 'es' },
    test: {
        include: ['tests/**/*.test.ts'],
        // Searches are bounded in router steps (tests/util.ts); a loaded machine only takes longer.
        testTimeout: 30000,
    },
})
