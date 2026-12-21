import { InvalidArgumentError } from "../../src/errors.js";
import { escapeHtml, highlight, SUPPORTED_LANGUAGES } from "./highlight.js";

/**
 * A small Markdown renderer for the documentation pages. It supports what the
 * pages use, and fails loudly on anything it does not understand, so a typo
 * shows up as an error (and a failing test) instead of a broken page.
 *
 * Supported (see docs/content/editing-these-docs.md for examples):
 *   front matter        --- title / summary / files ---
 *   headings            ## and ### (the page title comes from the front matter)
 *   paragraphs, **bold**, `code` (or ``code with ` in it``), [links](other-page#section)
 *   lists               "- item" and "1. item", nested by indenting 3 spaces
 *   code blocks         ```js src/path/to/file.js   (language, then an optional file label);
 *                       use four backticks to show a block that itself contains ```
 *   tables              | a | b |
 *   callouts            > [!NOTE], > [!TIP], > [!WARNING]
 *   placeholders        {{apiUrl}} and the other variables passed in; \{{apiUrl}} shows it as written
 *
 * All text is HTML-escaped: pages cannot contain raw HTML.
 */

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n?/;
const PAGE_SLUG_LINK = /^([a-z0-9-]+)(#[a-z0-9-]+)?$/;
const CALLOUTS = { NOTE: "Note", TIP: "Tip", WARNING: "Warning" };

/** Splits a page into its front matter ({ title, summary, files }) and its Markdown body. */
export function parsePage(source, name = "page") {
  const text = String(source).replace(/\r\n?/g, "\n");
  const match = FRONT_MATTER.exec(text);
  if (!match) {
    throw new InvalidArgumentError(`[docs] ${name} must start with front matter (--- title: ... ---).`);
  }

  const meta = {};
  for (const line of match[1].split("\n")) {
    if (line.trim() === "") continue;
    const field = /^(\w+):\s*(.*)$/.exec(line);
    if (!field) {
      throw new InvalidArgumentError(`[docs] ${name}: front matter line "${line}" is not "key: value".`);
    }
    meta[field[1]] = field[2].trim();
  }
  if (!meta.title) {
    throw new InvalidArgumentError(`[docs] ${name}: front matter needs a title.`);
  }

  return {
    meta: {
      title: meta.title,
      summary: meta.summary ?? "",
      files: meta.files ? meta.files.split(",").map((file) => file.trim()).filter(Boolean) : [],
    },
    body: text.slice(match[0].length),
  };
}

/**
 * Renders a page body. Returns:
 *   html       the page content
 *   headings   [{ level, id, text }] for "On this page"
 *   sections   [{ id, heading, text }] plain text per section, for search
 *   links      internal links ("page" or "page#section"), for the link checks in the tests
 */
export function renderMarkdown(body, { basePath = "", variables = {}, name = "page" } = {}) {
  const context = {
    basePath,
    name,
    headingIds: new Set(),
    headings: [],
    sections: [{ id: "", heading: "", text: [] }],
    links: [],
  };

  const filled = String(body)
    .replace(/\r\n?/g, "\n")
    .replace(/\\\{\{/g, "\u0001") // \{{name}} is shown as written, not replaced
    .replace(/\{\{(\w+)\}\}/g, (placeholder, key) => {
      if (!(key in variables)) {
        throw new InvalidArgumentError(`[docs] ${name}: unknown placeholder ${placeholder}.`);
      }
      return variables[key];
    })
    .replace(/\u0001/g, "{{");

  const html = renderBlocks(filled.split("\n"), context);

  return {
    html,
    headings: context.headings,
    sections: context.sections.map((section) => ({ ...section, text: section.text.join(" ") })),
    links: context.links,
  };
}

/* ---------- Blocks ---------- */

function renderBlocks(lines, context) {
  const output = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const fence = /^(`{3,})([\w-]*)[ \t]*(.*)$/.exec(line);
    if (fence) {
      const closing = new RegExp(`^${fence[1]}\\s*$`);
      const code = [];
      i += 1;
      while (i < lines.length && !closing.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      if (i >= lines.length) {
        throw new InvalidArgumentError(`[docs] ${context.name}: a code block (${line}) is never closed.`);
      }
      i += 1;
      output.push(renderCode(code.join("\n"), fence[2], fence[3].trim(), context));
      continue;
    }

    if (/^#\s/.test(line)) {
      throw new InvalidArgumentError(
        `[docs] ${context.name}: use ## for sections; the page title comes from the front matter.`,
      );
    }

    const heading = /^(#{2,4})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      output.push(renderHeading(heading[1].length, heading[2], context));
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const rows = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        rows.push(lines[i]);
        i += 1;
      }
      output.push(renderTable(rows, context));
      continue;
    }

    if (line.startsWith(">")) {
      const quoted = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quoted.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      output.push(renderQuote(quoted, context));
      continue;
    }

    if (listMarker(line)) {
      const { html, next } = renderList(lines, i, context);
      output.push(html);
      i = next;
      continue;
    }

    const paragraph = [];
    while (i < lines.length && lines[i].trim() !== "" && !startsBlock(lines, i)) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    const text = paragraph.join(" ");
    addText(context, text);
    output.push(`<p>${renderInline(text, context)}</p>`);
  }

  return output.join("\n");
}

function startsBlock(lines, i) {
  const line = lines[i];
  return (
    line.startsWith("```") ||
    /^#{1,4}\s/.test(line) ||
    line.startsWith(">") ||
    Boolean(listMarker(line)) ||
    isTableStart(lines, i)
  );
}

function isTableStart(lines, i) {
  return (
    lines[i].trimStart().startsWith("|") &&
    i + 1 < lines.length &&
    /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])
  );
}

function listMarker(line) {
  const match = /^([-*]|\d+\.)\s+/.exec(line);
  if (!match) return null;
  return { ordered: /\d/.test(match[1]), start: parseInt(match[1], 10), length: match[0].length };
}

function renderHeading(level, raw, context) {
  const text = plainText(raw);
  const id = uniqueId(slugify(text), context);

  context.headings.push({ level, id, text });
  if (level <= 3) {
    context.sections.push({ id, heading: text, text: [] });
  }

  return (
    `<h${level} id="${id}">${renderInline(raw, context)}` +
    `<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${level}>`
  );
}

function renderCode(code, language, label, context) {
  if (language && !SUPPORTED_LANGUAGES.includes(language)) {
    throw new InvalidArgumentError(
      `[docs] ${context.name}: unknown code language "${language}". Use one of: ${SUPPORTED_LANGUAGES.join(", ")}.`,
    );
  }

  addText(context, code);
  const caption = label ? `<figcaption>${escapeHtml(label)}</figcaption>` : "";

  return (
    `<figure class="code" data-language="${escapeHtml(language || "text")}">${caption}` +
    `<pre><code>${highlight(code, language || "text")}</code></pre></figure>`
  );
}

function renderTable(rows, context) {
  const cells = (row) =>
    row
      .trim()
      .replace(/^\|/, "")
      .replace(/(?<!\\)\|$/, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replace(/\\\|/g, "|"));

  const [header, , ...body] = rows;
  const headerCells = cells(header);

  const head = headerCells.map((cell) => `<th>${renderInline(cell, context)}</th>`).join("");
  const bodyRows = body
    .map((row) => {
      const values = cells(row);
      if (values.length !== headerCells.length) {
        throw new InvalidArgumentError(
          `[docs] ${context.name}: table row "${row.trim()}" has ${values.length} cells; the header has ${headerCells.length}.`,
        );
      }
      addText(context, values.join(" "));
      return `<tr>${values.map((cell) => `<td>${renderInline(cell, context)}</td>`).join("")}</tr>`;
    })
    .join("\n");

  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>\n${bodyRows}\n</tbody></table></div>`;
}

function renderQuote(lines, context) {
  const callout = /^\[!(\w+)\]\s*$/.exec(lines[0]?.trim() ?? "");
  if (callout) {
    const kind = callout[1].toUpperCase();
    if (!CALLOUTS[kind]) {
      throw new InvalidArgumentError(
        `[docs] ${context.name}: unknown callout [!${callout[1]}]. Use NOTE, TIP or WARNING.`,
      );
    }
    return (
      `<aside class="callout callout-${kind.toLowerCase()}">` +
      `<p class="callout-title">${CALLOUTS[kind]}</p>${renderBlocks(lines.slice(1), context)}</aside>`
    );
  }
  return `<blockquote>${renderBlocks(lines, context)}</blockquote>`;
}

/** Renders a list starting at line i, with items nested by indentation. */
function renderList(lines, start, context) {
  const first = listMarker(lines[start]);
  const items = [];
  let i = start;

  while (i < lines.length) {
    const marker = listMarker(lines[i]);
    if (!marker || marker.ordered !== first.ordered) break;

    const itemLines = [lines[i].slice(marker.length)];
    i += 1;

    // Indented lines (and blank lines followed by indented lines) belong to the item.
    while (i < lines.length) {
      if (/^\s{2,}\S/.test(lines[i])) {
        itemLines.push(lines[i].replace(/^ {1,4}/, ""));
        i += 1;
      } else if (lines[i].trim() === "" && i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) {
        itemLines.push("");
        i += 1;
      } else {
        break;
      }
    }
    items.push(itemLines);
  }

  const html = items
    .map((itemLines) => {
      if (itemLines.length === 1) {
        addText(context, itemLines[0]);
        return `<li>${renderInline(itemLines[0], context)}</li>`;
      }
      return `<li>${renderBlocks(itemLines, context)}</li>`;
    })
    .join("\n");

  const tag = first.ordered ? "ol" : "ul";
  const startAttribute = first.ordered && first.start !== 1 ? ` start="${first.start}"` : "";
  return { html: `<${tag}${startAttribute}>\n${html}\n</${tag}>`, next: i };
}

/* ---------- Inline ---------- */

function renderInline(text, context) {
  const codeSpans = [];
  let html = text.replace(/``\s?(.+?)\s?``|`([^`]+)`/g, (_, doubled, single) => {
    codeSpans.push(doubled ?? single);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });

  html = escapeHtml(html);

  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const target = resolveHref(href.replace(/&amp;/g, "&"), context);
    const external = /^https?:\/\//.test(target) ? ' rel="noopener noreferrer" target="_blank"' : "";
    return `<a href="${escapeHtml(target)}"${external}>${label}</a>`;
  });

  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${escapeHtml(codeSpans[index])}</code>`);
}

function resolveHref(href, context) {
  if (/^https?:\/\//.test(href) || href.startsWith("#")) {
    if (href.startsWith("#")) context.links.push(href);
    return href;
  }
  const page = PAGE_SLUG_LINK.exec(href);
  if (page) {
    context.links.push(href);
    return `${context.basePath}/${href}`;
  }
  throw new InvalidArgumentError(
    `[docs] ${context.name}: link "${href}" is not a page name ("models", "models#section"), an anchor ("#section") or a full URL.`,
  );
}

/* ---------- Helpers ---------- */

function addText(context, text) {
  context.sections.at(-1).text.push(plainText(text));
}

/** Markdown inline text without its markup, for ids, search and "On this page". */
function plainText(text) {
  return text
    .replace(/``\s?(.+?)\s?``/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .trim();
}

function slugify(text) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

function uniqueId(base, context) {
  let id = base;
  let n = 2;
  while (context.headingIds.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  context.headingIds.add(id);
  return id;
}
