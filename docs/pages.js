/**
 * The sidebar: every documentation page, in reading order.
 *
 * Each entry is the name of a file in docs/content/ without ".md". The page
 * title and summary come from the file's own front matter.
 *
 * To add a page: create docs/content/<name>.md, then add "<name>" below.
 * `npm test` checks that every page exists and every link works.
 */
export const SECTIONS = Object.freeze([
  {
    title: "Getting started",
    pages: ["introduction", "quick-start", "project-structure", "request-lifecycle"],
  },
  {
    title: "Building features",
    pages: ["adding-a-resource", "models", "controllers", "routes-and-roles", "errors", "database"],
  },
  {
    title: "Built-in features",
    pages: ["authentication", "logging", "rate-limiting", "scheduled-jobs", "health-checks"],
  },
  {
    title: "Testing and tools",
    pages: ["testing", "scripts"],
  },
  {
    title: "Reference",
    pages: ["configuration", "commands", "api-endpoints", "deployment", "nginx", "editing-these-docs"],
  },
]);
