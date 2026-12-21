import { escapeHtml } from "./highlight.js";

/**
 * The HTML around every documentation page: top bar, sidebar with search,
 * the page itself, "On this page" and links to the previous and next pages.
 *
 * Styles and behaviour live in docs/assets/ (docs.css and docs.js). Nothing
 * is inline, so the page works under a strict Content-Security-Policy.
 */

export function renderPage({ site, page, basePath }) {
  const index = site.order.indexOf(page.slug);
  const previous = site.pages.get(site.order[index - 1]);
  const next = site.pages.get(site.order[index + 1]);

  const toc = page.headings.filter((heading) => heading.level <= 3);

  const content = `
    <header class="page-head">
      <h1>${escapeHtml(page.title)}</h1>
      ${page.summary ? `<p class="page-summary">${escapeHtml(page.summary)}</p>` : ""}
      ${renderFiles(page.files)}
    </header>
    <div class="prose">
${page.html}
    </div>
    <nav class="pager" aria-label="Previous and next page">
      ${previous ? pagerLink(previous, basePath, "Previous", "pager-previous") : "<span></span>"}
      ${next ? pagerLink(next, basePath, "Next", "pager-next") : "<span></span>"}
    </nav>`;

  const aside = toc.length
    ? `<aside class="toc" aria-labelledby="toc-title">
        <p class="toc-title" id="toc-title">On this page</p>
        <ul>
          ${toc
            .map(
              (heading) =>
                `<li class="toc-level-${heading.level}"><a href="#${heading.id}">${escapeHtml(heading.text)}</a></li>`,
            )
            .join("\n          ")}
        </ul>
      </aside>`
    : `<aside class="toc" aria-hidden="true"></aside>`;

  return shell({ site, basePath, title: page.title, currentSlug: page.slug, content, aside });
}

export function renderNotFound({ site, basePath, slug }) {
  const content = `
    <header class="page-head">
      <h1>Page not found</h1>
      <p class="page-summary">There is no page called “${escapeHtml(slug)}”. Pick a page from the list, or search for what you need.</p>
    </header>
    <div class="prose">
      <p><a href="${basePath}/${site.order[0]}">Go to the introduction</a></p>
    </div>`;

  return shell({
    site,
    basePath,
    title: "Page not found",
    currentSlug: null,
    content,
    aside: `<aside class="toc" aria-hidden="true"></aside>`,
  });
}

function shell({ site, basePath, title, currentSlug, content, aside }) {
  return `<!DOCTYPE html>
<html lang="en-ZA">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} | ${escapeHtml(site.projectName)} developer guide</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="${basePath}/assets/docs.css">
  <script src="${basePath}/assets/docs.js" defer></script>
</head>
<body data-base-path="${escapeHtml(basePath)}">
  <a class="skip-link" href="#content">Skip to content</a>

  <header class="topbar">
    <button class="menu-button" type="button" aria-controls="sidebar" aria-expanded="false">Menu</button>
    <a class="brand" href="${basePath}/${site.order[0]}">
      <span class="brand-name">${escapeHtml(site.projectName)}</span>
      <span class="brand-sub">Developer guide</span>
    </a>
    <p class="env-note">Shown in development only</p>
  </header>

  <div class="layout">
    <nav class="sidebar" id="sidebar" aria-label="Documentation">
      <div class="search">
        <label class="visually-hidden" for="search-input">Search the documentation</label>
        <input id="search-input" type="search" placeholder="Search the docs" autocomplete="off" spellcheck="false">
        <kbd class="search-key" aria-hidden="true">/</kbd>
      </div>
      <div class="search-results" id="search-results" hidden aria-live="polite"></div>
      <div class="nav-groups" id="nav-groups">
        ${site.nav
          .map(
            (group) => `<div class="nav-group">
          <p class="nav-group-title">${escapeHtml(group.title)}</p>
          <ul>
            ${group.pages
              .map(
                (item) =>
                  `<li><a href="${basePath}/${item.slug}"${item.slug === currentSlug ? ' aria-current="page"' : ""}>${escapeHtml(item.title)}</a></li>`,
              )
              .join("\n            ")}
          </ul>
        </div>`,
          )
          .join("\n        ")}
      </div>
    </nav>

    <main class="content" id="content" tabindex="-1">
${content}
    </main>

    ${aside}
  </div>
</body>
</html>
`;
}

function renderFiles(files) {
  if (!files.length) return "";
  return `<p class="page-files"><span class="page-files-label">In the code</span> ${files
    .map((file) => `<code>${escapeHtml(file)}</code>`)
    .join(" ")}</p>`;
}

function pagerLink(page, basePath, label, className) {
  return `<a class="${className}" href="${basePath}/${page.slug}">
        <span class="pager-label">${label}</span>
        <span class="pager-title">${escapeHtml(page.title)}</span>
      </a>`;
}
