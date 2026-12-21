import { defineConfig } from 'vitest/config'

export default defineConfig({
    // Relative base so the build works from any static host path, including GitHub Pages.
    base: './',
    worker: { format: 'es' },
    test: {
        include: ['tests/**/*.test.ts'],
        // Generation runs until its time limit (5 s by default) while it can still tighten
        // the layout, so a test that generates twice outlives the 5 s vitest default.
        testTimeout: 30000,
    },
})
