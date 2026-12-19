# AGENTS.md

Instructions for coding agents working in this repo. It is the example code for the fullstack.school
article "SSE vs WebSockets for LLM streams, tested behind nginx" (https://fullstack.school/sse-vs-websockets/).

- Node 24.7 or later runs the TypeScript in `src/` and `test/` directly: no build step. Imports use the
  `.ts` extension, and only type syntax Node can strip is allowed (`erasableSyntaxOnly`).
- `npm run check` runs the type check, Biome and the tests. Run it before you finish.
- The README is checked in CI against the fullstack.school README standard
  (https://github.com/fullstack-school/example-kit). Code blocks marked `<!-- include: file#region -->` are
  copied from the `#region` markers in the source: change the source, then run
  `npx --yes -p github:fullstack-school/example-kit check-readme --fix`.
- Keep runtime dependencies at zero unless the article is about one.
- The tests start headless Chrome (`CHROME` overrides the path) and nginx (`NGINX` overrides it; without it
  the nginx tests skip locally and fail on CI). They time real streams, so run them one file at a time, as
  `npm test` does.
