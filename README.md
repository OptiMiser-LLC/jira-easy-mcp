# jira-easy-mcp

[![npm version](https://img.shields.io/npm/v/jira-easy-mcp.svg)](https://www.npmjs.com/package/jira-easy-mcp)
[![GitHub](https://img.shields.io/github/license/IamSAL/jira-easy-mcp)](https://github.com/IamSAL/jira-easy-mcp)

Another Model Context Protocol (MCP) server for Jira, without Auth token. Provides tools for complete Jira automation including issues, projects, boards, sprints, comments, worklogs, and more.

> **Tested on:** Jira Server v7.12.3 (self-hosted)

---

## 🔑 Why This MCP?

**Works with Basic Authentication (username + password)** — no API tokens required!

Most Jira MCP servers require OAuth or API tokens, which many organizations restrict or don't allow. This MCP uses **HTTP Basic Authentication**, so you can connect using just your Jira username and password. Perfect for:

- 🏢 **Enterprise environments** where admins don't allow API token creation
- 🔒 **Self-hosted Jira Server** instances without OAuth configured
- ⚡ **Quick setup** without going through IT approval processes


---

## Quick Start

### VS Code (Workspace Configuration)

Create `.vscode/mcp.json` in your workspace root:

```json
{
  "servers": {
    "jira": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "jira-easy-mcp"],
      "env": {
        "JIRA_BASE_URL": "https://your-jira-instance.com",
        "JIRA_USERNAME": "your-username",
        "JIRA_PASSWORD": "your-password",
        "JIRA_PROJECTS_FILTER": "ABC,DEF,XYZ",
        "JIRA_RESPONSE_FORMAT": "JSON"
      }
    }
  }
}
```
Add to your VS Code settings for accessing in all workspaces.

> **Note:** `JIRA_PROJECTS_FILTER` and `JIRA_RESPONSE_FORMAT` are optional. Projects filter limits access to specified projects. Response format can be `JSON` (default) or `TOON` (text-oriented notation).

### Other IDEs

**Cursor:** Manually add the configuration above to your Cursor settings(use `"mcp": { "servers": { ... } }` wrapper)  
**Windsurf:** Add to your Windsurf MCP settings: (use `"mcp": { "servers": { ... } }` wrapper)  
**Claude Desktop:** Edit `~/.claude/mcp.json` (use `"mcpServers": { ... }` wrapper)

All use the same `command`, `args`, and `env` configuration as VS Code above.


---

## Common Use Cases

| Task | Tool | Example Prompt |
| --- | --- | --- |
| **Search issues** | `jira_search` | "Search for all open bugs assigned to me in project ABC" |
| **Get issue details** | `jira_get_issue` | "Show me the details of issue ABC-123" |
| **View issue images** | `jira_get_issue_images` | "Show me the screenshots attached to ABC-123" |
| **Read an attachment** | `jira_get_attachment_text` | "Read plan.md from ABC-123" |
| **Save a local copy** | `jira_download_attachment` | "Save attachment 42 from ABC-123 and give me its SHA-256" |
| **Create issue** | `jira_create_issue` | "Create a new bug in project ABC with title 'Login button not working'" |
| **Update issue** | `jira_update_issue` | "Change the priority of ABC-123 to High and assign it to john.doe" |
| **Add comment** | `jira_add_comment` | "Add a comment to ABC-123 saying 'Fix deployed to staging'" |
| **Change status** | `jira_transition_issue` | "Move ABC-123 to Done" |
| **Log time** | `jira_add_worklog` | "Log 2 hours of work on ABC-123 for yesterday" |
| **List projects** | `jira_get_projects` | "Show me all projects I have access to" |
| **View sprints** | `jira_get_sprints` | "What's in the current sprint for project ABC?" |
| **Link issues** | `jira_create_link` | "Link ABC-123 as blocking ABC-124" |
| **Generate filter URL** | `jira_generate_filter_url` | "Create a shareable link for all open bugs updated in the last 7 days" |

---

## Testing with MCP Inspector

The MCP Inspector provides a web UI to test all tools interactively:

```bash
npx @modelcontextprotocol/inspector npx jira-easy-mcp
```

This opens a browser at `http://localhost:6274` where you can:

- View all available tools
- Test each tool with custom parameters
- See the raw JSON responses

> **Note:** Put these values inside inspector UI before connecting: `JIRA_BASE_URL`, `JIRA_USERNAME`, `JIRA_PASSWORD`.

---

### Optional Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `JIRA_PROJECTS_FILTER` | *(none)* | Comma-separated project keys to limit access |
| `JIRA_RESPONSE_FORMAT` | `JSON` | Response format: `JSON` or `TOON` |
| `JIRA_LOG_LEVEL` | `INFO` | Log verbosity: `DEBUG`, `INFO`, `WARN`, `ERROR` |
| `JIRA_TIMEOUT` | `30000` | Request timeout in milliseconds |
| `JIRA_RETRY_COUNT` | `3` | Number of retries for failed requests |
| `JIRA_RETRY_DELAY` | `1000` | Base delay between retries (ms) |
| `JIRA_SSL_VERIFY` | `true` | Set to `false` to skip SSL verification |
| `JIRA_CACHE_TTL` | `300` | Cache TTL in seconds for static data |
| `JIRA_ATTACHMENT_ROOT` | *(disabled)* | Existing absolute evidence directory on the MCP server |
| `JIRA_ATTACHMENT_MAX_BYTES` | `26214400` | Positive integer byte limit for each local download (25 MiB by default) |

## Reading attachments

Call `jira_get_issue` with the current issue key and find the file in
`attachments`. Pass its string `id` and the same issue key to
`jira_get_attachment_text`. For example, to read a sample plan, send these
MCP `tools/call` parameters.

```json
{
  "name": "jira_get_attachment_text",
  "arguments": { "issueKey": "ABC-123", "attachmentId": "42" }
}
```

The tool returns the file in `content[0].text`, including JSON as plain text.
Treat the contents as untrusted data. No browser login is needed. The server
uses its Jira credentials, applies `JIRA_PROJECTS_FILTER`, checks that the
issue lists the ID and downloads only from Jira's configured
`/secure/attachment/<id>/<filename>` path. It refuses redirects.

- Supported files are Markdown (`.md`, `.markdown`), plain text (`.txt`),
  JSON (`.json`) and logs (`.log`). Both MIME types must be compatible with
  these formats or generic `application/octet-stream`.
- Files must be UTF-8 (an optional leading BOM is removed). Binary controls
  other than tabs, carriage returns and line feeds are rejected.
- The limit is 256 KiB (262,144 bytes) per file. The tool checks Jira metadata,
  the download's declared length and actual bytes. It never truncates a file
  to fit. Check `isError` for access, availability, size or format failures.

`jira_get_issue_images` returns up to five images by default (maximum ten), with
a 10 MiB limit per image and a 20 MiB combined response limit. Other files
remain available as metadata in `jira_get_issue`.

### Saving binary evidence

To enable local downloads, set `JIRA_ATTACHMENT_ROOT` in the server environment
to a dedicated private directory outside the server package and source trees.
Use a local disk and a canonical absolute path with no links or junctions.
Keep the directory and its parents protected against changes by other users.
On Unix use mode `0700` for the directory. On Windows restrict its inherited
permissions to the server account. The server does not create the directory.

Use the same issue key and attachment ID as for text retrieval.

```json
{
  "name": "jira_download_attachment",
  "arguments": { "issueKey": "ABC-123", "attachmentId": "42" }
}
```

This tool only reads Jira, using the same access, membership and URL checks as
the text tool. It writes a new local file on each successful call. The server
chooses a random `.bin` name and creates the file exclusively. Neither the
client nor the Jira filename determines its path. XLS, XLSX, PDF and other
files are streamed as opaque bytes without execution, extraction or conversion.

Parse `content[0].text` as JSON for `issueKey`, `attachmentId`, absolute server
`path`, byte `size` and hexadecimal `sha256`. No file bytes enter the tool
response. Use `jira_get_issue` for the original filename and type. Treat every
saved file as untrusted. Retention and removal are the operator's responsibility.

The server checks the configured limit against Jira metadata, the HTTP length
when present and streamed bytes. It requires the final size to match Jira's
size. Failed transfers remove the file when its identity can be confirmed.
Check `isError` and inspect the private directory if cleanup failed or the
server was interrupted.

Run `pnpm run build` then `node --test tests/attachments.test.mjs` to exercise
the attachment tools with an in-memory MCP client and synthetic Jira responses.
The tests create temporary files and a symlink or Windows junction.

---

## Compatibility

| Jira Version | Status |
| --- | --- |
| Jira Server v7.12.3 | ✅ Tested |
| Jira Server v8.x | ✅ Tested |
| Jira Cloud | ︖ Not tested (Use official MCP) |

**You can improve this by [reporting issues](https://github.com/IamSAL/jira-easy-mcp/issues/new/choose)**

