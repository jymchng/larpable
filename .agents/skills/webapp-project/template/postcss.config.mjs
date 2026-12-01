/**
 * Tailwind 3 runs as a PostCSS plugin, so Next only needs to know about the
 * plugin list. `autoprefixer` is last so vendor prefixes are added after
 * Tailwind has expanded its utilities.
 */
const config = {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};

export default config;
