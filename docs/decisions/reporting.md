# Credits report

## The credits report's Markdown is written by hand

- `credits.report.json` is written with `JSON.stringify`. `credits.report.md` (a heading, a list and one table) is written by hand with the library's `escapeText` (`src/library/folder.ts`), as `index.md` and `log.md` are. One escaping rule means a credit cannot forge a link.
- `markdown-table` or mdast would add dependencies for twenty lines.
- `library check` compares the JSON; the Markdown is never parsed beyond its table rows.
- The names are `credits.report.*`, not `credits.*`: `credits` is a natural asset id, whose card would be `credits.md`.
