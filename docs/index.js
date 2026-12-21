import fs from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { NotFoundError } from "../src/errors.js";
import { parsePage, renderMarkdown } from "./lib/markdown.js";
import { renderNotFound, renderPage } from "./lib/layout.js";
import { SECTIONS } from "./pages.js";

/**
 * The developer documentation, served at /documentation when the server runs
 * with NODE_ENV=development. src/server.js loads this file only in development,
 * and src/app.js refuses to mount it in any other environment.
 *
 * Pages are read from docs/content/ on every request, so an edit shows up as
 * soon as you refresh the browser; no restart and no build step.
 */

const DOCS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const CONTENT_DIR = path.join(DOCS_DIR, "content");
const ASSETS_DIR = path.join(DOCS_DIR, "assets");

// Only these files are served from docs/assets/.
const ASSETS = Object.freeze({
  "docs.css": "text/css; charset=utf-8",
  "docs.js": "text/javascript; charset=utf-8",
});

// Everything the pages use comes from this server, so the policy can be strict.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Creates the Express router for the documentation.
 *
 *   apiPrefix    API_PREFIX, used in the examples ({{apiUrl}})
 *   port         PORT, used in the examples ({{port}})
 *   projectName  shown in the top bar; defaults to the name in package.json
 */
export function createDocsRouter({
  apiPrefix = "/api/v1",
  port = 3000,
  projectName = readProjectName(),
} = {}) {
  const router = Router();

  router.use((req, res, next) => {
    res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/", (req, res) => {
    res.redirect(302, `${req.baseUrl}/${SECTIONS[0].pages[0]}`);
  });

  router.get("/assets/:file", async (req, res) => {
    const type = ASSETS[req.params.file];
    if (!type) {
      throw new NotFoundError(`Documentation file ${req.params.file}`);
    }
    res.type(type).send(await readFile(path.join(ASSETS_DIR, req.params.file), "utf8"));
  });

  router.get("/search-index.json", async (req, res) => {
    const site = await loadSite(siteOptions(req, apiPrefix, port, projectName));
    res.json(site.searchIndex);
  });

  router.get("/:slug", async (req, res) => {
    const options = siteOptions(req, apiPrefix, port, projectName);
    const site = await loadSite(options);
    const page = site.pages.get(req.params.slug);

    if (!page) {
      res
        .status(404)
        .type("html")
        .send(renderNotFound({ site, basePath: options.basePath, slug: req.params.slug }));
      return;
    }

    res.type("html").send(renderPage({ site, page, basePath: options.basePath }));
  });

  return router;
}

/**
 * Reads and renders every page. Used by the router, and by the tests that
 * check every page, link and file reference.
 */
export async function loadSite({ basePath = "/documentation", variables = {}, projectName = "api" } = {}) {
  const pages = new Map();
  const order = [];
  const nav = [];

  for (const section of SECTIONS) {
    const group = { title: section.title, pages: [] };

    for (const slug of section.pages) {
      const name = `docs/content/${slug}.md`;
      const source = await readFile(path.join(CONTENT_DIR, `${slug}.md`), "utf8");
      const { meta, body } = parsePage(source, name);
      const rendered = renderMarkdown(body, { basePath, variables, name });

      pages.set(slug, { slug, group: section.title, ...meta, ...rendered });
      order.push(slug);
      group.pages.push({ slug, title: meta.title });
    }

    nav.push(group);
  }

  const searchIndex = order.map((slug) => {
    const page = pages.get(slug);
    return {
      slug,
      title: page.title,
      summary: page.summary,
      sections: page.sections.filter((section) => section.id || section.text),
    };
  });

  return { projectName, pages, order, nav, searchIndex };
}

/* ---------- Helpers (module-private) ---------- */

function siteOptions(req, apiPrefix, port, projectName) {
  const baseUrl = `${req.protocol}://${req.get("host")}`;
  return {
    basePath: req.baseUrl,
    projectName,
    variables: {
      baseUrl,
      apiPrefix,
      apiUrl: `${baseUrl}${apiPrefix}`,
      port: String(port),
      projectName,
    },
  };
}

function readProjectName() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(DOCS_DIR, "..", "package.json"), "utf8"));
    return pkg.name || "api";
  } catch {
    return "api";
  }
}
