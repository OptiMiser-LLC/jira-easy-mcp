# jira-easy-mcp

This TypeScript MCP server exposes Jira operations to clients over stdio.
See the [README](README.md) for setup, authentication and attachment handling.

## Shared documentation

Locate the shared [OptiMiser agent repository](https://github.com/OptiMiser-LLC/agent)
through the active workspace. Paths below are relative to that checkout.

- Repository discovery and ownership — `repositories/README.md` and
  `workspace/guides/repository-relationships.md`
- Shared development workflow — `workspace/instructions/development.md`
- Documentation ownership — `documentation-layout.md`
- Agent setup and integrations — `integrations/README.md`

Keep source and tests here. Follow the shared documentation layout
for durable technical notes. If the shared checkout is unavailable, report
the missing location before editing shared documentation.

## Repository-specific requirements

- Edit `src/` and rebuild generated `dist/` output. Reserve stdout for MCP
  messages. Keep credentials and private Jira data out of logs and fixtures.
- Preserve project access and attachment membership checks. Treat downloads
  as untrusted files. See [Reading attachments](README.md#reading-attachments)
  for storage requirements and limits.
- Use an isolated checkout for builds when a client runs this checkout's
  compiled server. Keep live Jira writes, server reloads and package releases
  separate from local verification.

## Testing and validation

From the repository root with Node.js and pnpm installed, run
`pnpm install --frozen-lockfile`, `pnpm run typecheck`, `pnpm run lint` and
`pnpm run build`. After building, run `node --test tests/attachments.test.mjs`.
The suite uses an in-memory client, synthetic responses and temporary files.
It needs permission to create a symlink or junction and requires no live Jira access.
