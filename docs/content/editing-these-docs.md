---
title: Editing these docs
summary: Every page is a Markdown file in docs/content. Edit one, save, and refresh the browser.
files: docs/content/, docs/pages.js, tests/framework/documentation.test.js
---

## Where things are

```text
docs/
  content/      one Markdown file per page (this page is editing-these-docs.md)
  pages.js      the sidebar: which pages exist, in which order
  index.js      serves the pages at /documentation (development only)
  lib/          turns Markdown into HTML
  assets/       the styles and the search
```

Pages are read on every request, so a saved change shows up when you refresh. No restart and no build.

## Adding a page

1. Create `docs/content/<name>.md`, starting with front matter:

```text docs/content/invoices.md
---
title: Invoices
summary: One sentence that says what this page is for.
files: src/models/invoiceModel.js, src/controllers/invoiceController.js
---

## First section

Your text.
```

2. Add `"<name>"` to the right section in `docs/pages.js`.
3. Run `npm test`. It checks every page, link and file name (see below).

| Front matter | Shown as |
|---|---|
| `title` | The page title and its name in the sidebar (required) |
| `summary` | The line under the title, and the description in search results |
| `files` | The "In the code" line: comma-separated paths. Each one must exist |

## What you can write

| You write | You get |
|---|---|
| `## Section` and `### Smaller section` | Headings; they appear under "On this page" |
| `**bold**` | **Bold** |
| `` `code` `` | `Inline code` |
| `[Models](models)` | A link to another page |
| `[Storage methods](models#storage-methods)` | A link to a section of another page |
| `[Rules](#rules)` | A link to a section of this page |
| `[Express](https://expressjs.com)` | A link to another website (opens in a new tab) |
| `- item` or `1. item` | Lists; indent by three spaces to put something inside an item |
| `\| a \| b \|` rows | Tables |
| `> [!NOTE]`, `> [!TIP]` or `> [!WARNING]` followed by `>` lines | A highlighted box |

Code blocks name their language and, if useful, their file. (The example below is wrapped in four backticks, so that it can show three.)

````text
```js src/models/invoiceModel.js
export class InvoiceModel extends BaseModel {}
```
````

Languages: `js`, `json`, `bash`, `sql`, `env`, `http`, `nginx` and `text`.

A section's link name is its heading in lower case, with spaces and punctuation turned into dashes: "Storage methods" becomes `#storage-methods`.

## Placeholders

These are replaced with this server's real values, so examples can be copied as they are:

| Placeholder | Becomes |
|---|---|
| `\{{apiUrl}}` | {{apiUrl}} |
| `\{{baseUrl}}` | {{baseUrl}} |
| `\{{apiPrefix}}` | {{apiPrefix}} |
| `\{{port}}` | {{port}} |
| `\{{projectName}}` | {{projectName}} |

To show a placeholder as written, as in the first column above, put a backslash in front of it: `\\{{apiUrl}}`.

## Writing well

- **One page per feature.** Start with what it is for, then how to use it, then the details.
- **Show, then explain.** A complete example that works when pasted beats a paragraph.
- **Name the file** above every code block that belongs in one.
- **Short sentences, plain words.** Write for someone on their first day.

## What the tests check

`tests/framework/documentation.test.js` fails if:

- a page in `docs/pages.js` has no file, or a file in `docs/content/` is not in `docs/pages.js`;
- a page cannot be rendered (an unclosed code block, an unknown language or placeholder, a table row with the wrong number of cells);
- a link points to a page or section that does not exist;
- a path in `files:` does not exist in the project.

So when you rename a file or a heading, `npm test` tells you which pages to update.
