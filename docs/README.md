# Developer documentation

The developer guide for this project. To read it, start the server in development and open the documentation page:

```bash
npm run dev
# then open http://localhost:3000/documentation
```

It is only served when `NODE_ENV=development`; in every other environment this folder is never loaded.

- `content/` holds one Markdown file per page.
- `pages.js` sets the order of the pages in the sidebar.

To add or change a page, see the "Editing these docs" page in the guide, or `content/editing-these-docs.md`. `npm test` checks every page, link and file reference.
