/**
 * FRAMEWORK TEST: the developer documentation in docs/.
 *
 * Keeps the docs honest: every page renders, every link and section exists,
 * every file a page refers to exists, and the docs are served in development
 * only.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";

import { CONTENT_DIR, createDocsRouter, loadSite } from "../../docs/index.js";
import { SECTIONS } from "../../docs/pages.js";
import { parsePage, renderMarkdown } from "../../docs/lib/markdown.js";
import { PROJECT_ROOT } from "../../src/config.js";
import { createApp } from "../../src/app.js";
import { errorHandler } from "../../src/middleware/errorHandler.js";
import { ConfigurationError, InvalidArgumentError } from "../../src/errors.js";
import { modelClasses } from "../../src/register.js";
import { createInMemoryModel, TEST_JWT } from "../helpers/index.js";

const VARIABLES = {
  baseUrl: "http://localhost:3000",
  apiPrefix: "/api/v1",
  apiUrl: "http://localhost:3000/api/v1",
  port: "3000",
  projectName: "test-project",
};

describe("documentation content", () => {
  let site;

  before(async () => {
    site = await loadSite({ basePath: "/documentation", variables: VARIABLES, projectName: "test-project" });
  });

  test("every page in docs/pages.js has a file, and every file is in docs/pages.js", () => {
    const listed = SECTIONS.flatMap((section) => section.pages).sort();
    const files = fs
      .readdirSync(CONTENT_DIR)
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -3))
      .sort();

    assert.deepEqual(files, listed);
    assert.equal(new Set(listed).size, listed.length, "a page is listed twice in docs/pages.js");
  });

  test("every page has a title and a summary", () => {
    for (const page of site.pages.values()) {
      assert.ok(page.title, `${page.slug} has no title`);
      assert.ok(page.summary, `${page.slug} has no summary`);
    }
  });

  test("every link points to an existing page and section", () => {
    const problems = [];

    for (const page of site.pages.values()) {
      for (const link of page.links) {
        const [slug, anchor] = link.startsWith("#") ? [page.slug, link.slice(1)] : link.split("#");
        const target = site.pages.get(slug);

        if (!target) {
          problems.push(`${page.slug}: link to unknown page "${link}"`);
        } else if (anchor && !target.headings.some((heading) => heading.id === anchor)) {
          problems.push(`${page.slug}: link to unknown section "${link}"`);
        }
      }
    }

    assert.deepEqual(problems, []);
  });

  test('every path in "files:" exists in the project', () => {
    const missing = [];

    for (const page of site.pages.values()) {
      for (const file of page.files) {
        if (!fs.existsSync(path.join(PROJECT_ROOT, file))) {
          missing.push(`${page.slug}: ${file}`);
        }
      }
    }

    assert.deepEqual(missing, []);
  });

  test("no placeholder is left unreplaced", () => {
    for (const page of site.pages.values()) {
      assert.doesNotMatch(page.html, /\{\{(apiUrl|baseUrl|apiPrefix|port|projectName)\}\}(?!<\/code>)/, page.slug);
    }
  });
});

describe("Markdown renderer (docs/lib/markdown.js)", () => {
  const render = (body) => renderMarkdown(body, { basePath: "/documentation", variables: VARIABLES });

  test("escapes HTML, so a page cannot inject markup", () => {
    const { html } = render('A <script>alert("x")</script> and `<b>code</b>`.');

    assert.doesNotMatch(html, /<script>|<b>/);
    assert.match(html, /&lt;script&gt;/);
  });

  test("gives headings ids and lists them", () => {
    const { html, headings } = render("## Storage methods\n\n### Storage methods");

    assert.match(html, /<h2 id="storage-methods">/);
    assert.deepEqual(
      headings.map((heading) => heading.id),
      ["storage-methods", "storage-methods-2"],
    );
  });

  test("turns page links into documentation links", () => {
    const { html } = render("See [Models](models#storage-methods) and [Express](https://expressjs.com).");

    assert.match(html, /href="\/documentation\/models#storage-methods"/);
    assert.match(html, /href="https:\/\/expressjs.com" rel="noopener noreferrer" target="_blank"/);
  });

  test("highlights code and shows its file name", () => {
    const { html } = render('```js src/app.js\nconst a = "b"; // note\n```');

    assert.match(html, /<figcaption>src\/app.js<\/figcaption>/);
    assert.match(html, /<span class="tok-keyword">const<\/span>/);
    assert.match(html, /<span class="tok-string">&quot;b&quot;<\/span>/);
    assert.match(html, /<span class="tok-comment">\/\/ note<\/span>/);
  });

  test("renders tables, callouts, nested lists and placeholders", () => {
    const { html } = render(
      [
        "| A | B |",
        "|---|---|",
        "| `x \\| y` | {{apiUrl}} |",
        "",
        "> [!WARNING]",
        "> Careful.",
        "",
        "1. Step",
        "   - detail",
      ].join("\n"),
    );

    assert.match(html, /<td><code>x \| y<\/code><\/td><td>http:\/\/localhost:3000\/api\/v1<\/td>/);
    assert.match(html, /<aside class="callout callout-warning"><p class="callout-title">Warning<\/p><p>Careful.<\/p><\/aside>/);
    assert.match(html, /<ol>\n<li><p>Step<\/p>\n<ul>\n<li>detail<\/li>/);
  });

  test("shows an escaped placeholder as written", () => {
    assert.match(render("`\\{{apiUrl}}`").html, /<code>\{\{apiUrl\}\}<\/code>/);
  });

  test("refuses broken Markdown with a clear message", () => {
    assert.throws(() => render("```js\nnever closed"), InvalidArgumentError);
    assert.throws(() => render("```cobol\nx\n```"), /unknown code language "cobol"/);
    assert.throws(() => render("{{nope}}"), /unknown placeholder \{\{nope\}\}/);
    assert.throws(() => render("[x](../secret.html)"), /is not a page name/);
    assert.throws(() => render("| a | b |\n|---|---|\n| 1 |"), /has 1 cells; the header has 2/);
    assert.throws(() => render("# Title"), /use ## for sections/);
  });

  test("reads the front matter", () => {
    const { meta } = parsePage("---\ntitle: Models\nsummary: About models.\nfiles: a.js, b.js\n---\n## Hi");

    assert.deepEqual(meta, { title: "Models", summary: "About models.", files: ["a.js", "b.js"] });
  });
});

describe("serving the documentation", () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = express();
    app.use("/documentation", createDocsRouter({ apiPrefix: "/api/v1", projectName: "test-project" }));
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/documentation`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("/documentation opens the first page", async () => {
    const res = await fetch(baseUrl, { redirect: "manual" });

    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), `/documentation/${SECTIONS[0].pages[0]}`);
  });

  test("serves every page as HTML, with this server's address in the examples", async () => {
    for (const slug of SECTIONS.flatMap((section) => section.pages)) {
      const res = await fetch(`${baseUrl}/${slug}`);
      const html = await res.text();

      assert.equal(res.status, 200, slug);
      assert.match(res.headers.get("content-type"), /text\/html/);
      assert.match(res.headers.get("content-security-policy"), /script-src 'self'/);
      assert.doesNotMatch(html, /\{\{apiUrl\}\}(?!<\/code>)/);
    }

    const quickStart = await (await fetch(`${baseUrl}/quick-start`)).text();
    assert.match(quickStart, new RegExp(`${baseUrl.replace("/documentation", "")}/health`));
  });

  test("an unknown page responds 404 with a page that links back", async () => {
    const res = await fetch(`${baseUrl}/no-such-page`);

    assert.equal(res.status, 404);
    assert.match(await res.text(), /Page not found/);
  });

  test("serves only the known asset files", async () => {
    const css = await fetch(`${baseUrl}/assets/docs.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type"), /text\/css/);

    const other = await fetch(`${baseUrl}/assets/..%2Findex.js`);
    assert.notEqual(other.status, 200);
  });

  test("serves a search index of every page and section", async () => {
    const index = await (await fetch(`${baseUrl}/search-index.json`)).json();

    assert.equal(index.length, SECTIONS.flatMap((section) => section.pages).length);
    const models = index.find((page) => page.slug === "models");
    assert.ok(models.sections.some((section) => section.id === "storage-methods"));
  });
});

describe("development only (src/app.js)", () => {
  const models = () =>
    Object.fromEntries(
      Object.entries(modelClasses).map(([key, ModelClass]) => [key, createInMemoryModel(ModelClass).model]),
    );

  test("refuses to mount the documentation outside development", () => {
    for (const nodeEnv of ["production", "test", undefined]) {
      assert.throws(
        () =>
          createApp({
            models: models(),
            config: { nodeEnv, jwt: TEST_JWT },
            documentation: createDocsRouter(),
          }),
        ConfigurationError,
      );
    }
  });

  test("without the documentation, /documentation is an unknown route", async () => {
    const app = createApp({ models: models(), config: { nodeEnv: "production", jwt: TEST_JWT } });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/documentation`);
      assert.equal(res.status, 404);
      assert.equal((await res.json()).error.message, "Route GET /documentation not found");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("in development, the documentation is served at /documentation", async () => {
    const app = createApp({
      models: models(),
      config: { nodeEnv: "development", jwt: TEST_JWT },
      documentation: createDocsRouter(),
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/documentation/introduction`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /<h1>Introduction<\/h1>/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
