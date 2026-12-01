/**
 * One formatter, one configuration. `prettier-plugin-tailwindcss` sorts class
 * names in `cn()`/`cva()` calls too, so merge helpers cannot quietly drift out
 * of the project's conventional class order.
 */
/** @type {import("prettier").Config} */
const config = {
  semi: true,
  singleQuote: false,
  trailingComma: "all",
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  arrowParens: "always",
  bracketSpacing: true,
  endOfLine: "lf",
  plugins: ["prettier-plugin-tailwindcss"],
  tailwindFunctions: ["cn", "cva", "clsx", "twMerge"],
  overrides: [
    { files: ["*.md", "*.mdx"], options: { proseWrap: "preserve" } },
    { files: ["*.yml", "*.yaml"], options: { singleQuote: false } },
  ],
};

export default config;
