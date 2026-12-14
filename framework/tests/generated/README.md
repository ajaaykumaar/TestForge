# AI-generated specs

Specs created by any AI tool land here — through the MCP server (`testforge_save_spec`) or the
**Import AI spec** action on the Test Cases screen. They are ordinary Playwright specs: they import
`test`/`expect` from `../../fixtures`, use page objects through `pm`, and carry `@tags`, so the
Test Matrix runs them like hand-written ones.

Every saved file is validated (TypeScript type-check + `playwright test --list`) before it shows up
as runnable. Move a spec into the matching `tests/<type>/` folder once it has been reviewed.

See `docs/AI_TEST_AUTHORING.md` for the authoring contract given to AI tools.
