# mcp-server-rt image

A container image of [mcp-server-rt](https://github.com/bestpractical/mcp-server-rt), Best Practical's
MCP server for [RT](https://bestpractical.com/request-tracker), served over MCP Streamable HTTP by
[supergateway](https://github.com/supercorp-ai/supergateway). mcp-server-rt itself only speaks stdio,
so it can't be reached over the network on its own.

```
docker run --rm -p 8000:8000 \
  -e RT_URL=https://rt.example.com -e RT_TOKEN=<token> -e SUPERGATEWAY_API_KEY=<random> \
  ghcr.io/<owner>/<repo>:0.3.0-1
# MCP endpoint: http://localhost:8000/mcp (send Authorization: Bearer <random>), health: /healthz
```

| Variable | |
| --- | --- |
| `RT_URL` | Your RT, 6.0 or later (REST 2.0) |
| `RT_TOKEN` | An RT auth token (Settings > Auth Tokens). Everything is done as its user |
| `RT_TOKEN_FILE` | Instead of `RT_TOKEN`: a file holding the token, e.g. `/run/secrets/rt_token` |
| `SUPERGATEWAY_API_KEY` | Callers must send this as a bearer token. Required: the container won't start without a key |
| `SUPERGATEWAY_API_KEY_FILE` | Instead of `SUPERGATEWAY_API_KEY`: a file of keys, one per line, e.g. `/run/secrets/mcp_api_key` |

The server speaks plain HTTP, so put it behind a TLS-terminating proxy if it's reachable beyond localhost.

The default arguments serve every tool. mcp-server-rt has no read-only mode, so to offer only some,
replace the arguments and list them with `--tools` (any other call is refused by supergateway):

```
docker run ... ghcr.io/<owner>/<repo>:0.3.0-1 \
  --stdio=rt-compact --outputTransport=streamableHttp --port=8000 --healthEndpoint=/healthz \
  --tools=search_tickets --tools=get_ticket --tools=get_ticket_history
```

and give the RT user only the rights it needs.

## Several RTs

One server can serve several RTs with a single set of tools, so a client's context holds each tool
once rather than once per RT. Every tool gets a required argument `rt` naming the RT, described with
what each holds; calls go to that RT's mcp-server-rt (one per RT, each with only its own URL and token).

| Variable | |
| --- | --- |
| `RT_INSTANCES` | The RTs' names, comma-separated, e.g. `helpdesk,bpms`: the values of `rt` |
| `RT_URL_<NAME>` | That RT's URL. `NAME` is the name in capitals, other characters as `_` |
| `RT_TOKEN_<NAME>` or `RT_TOKEN_FILE_<NAME>` | Its auth token, or a file holding it |
| `RT_ABOUT_<NAME>` | Optional: what that RT holds, for the model choosing one |

```
docker run --rm -p 8000:8000 -e SUPERGATEWAY_API_KEY=<random> \
  -e RT_INSTANCES=helpdesk,bpms \
  -e RT_URL_HELPDESK=https://helpdesk.example.com -e RT_TOKEN_HELPDESK=<token> -e RT_ABOUT_HELPDESK="faults and support" \
  -e RT_URL_BPMS=https://bpms.example.com -e RT_TOKEN_BPMS=<token> -e RT_ABOUT_BPMS="orders and contracts" \
  ghcr.io/<owner>/<repo>:<tag>
```

Without `RT_INSTANCES`, it serves the one RT in `RT_URL` and `RT_TOKEN`, with no `rt` argument.

## Smaller results

mcp-server-rt passes RT's REST responses through almost unchanged, which wastes a client's context:
REST URLs on every object, mail headers, MIME container parts, an HTML copy of every emailed message,
and binary attachments as base64 (one PDF can be hundreds of kilobytes). So the image runs it behind
`rt-compact` (`compact/`), which shrinks the results of the read tools on the way out:

- References such as `{"type":"user","id":"bob","_url":"…"}` become `"bob"`; REST URLs, empty values
  and unset dates are dropped. Ticket links to RT's web UI are kept.
- `get_transaction`: message text only. HTML is dropped where a plain-text version exists and converted
  to markdown where not (keeping links, tables and quoted text), bodies over 20,000 characters are cut
  short, binary attachments are listed without content, and only From/To/Cc/Date/Subject/Reply-To
  headers are kept.
- `get_ticket`: set custom fields as `{"Name": value}`; only ticket links and lifecycle transitions
  are kept from `_hyperlinks`; the queue is given by name.
- `get_ticket_history` leaves out RT's records of the notifications it sent (counted in
  `HiddenEmailRecords`); `get_ticket_attachments` lists only files; `get_attachment` returns text in
  full, HTML as markdown, but not binary content.
- `get_queue`, `get_queue_fields`, `search_tickets`, `lookup_user` and `list_queues` lose the same
  bookkeeping. Other tools, including all writes, are passed through untouched.

The affected tool descriptions are updated to say so. On a test RT, reading a ticket (the ticket, its
history and four messages, one an Outlook email with a PDF) went from about 248,000 characters to 3,700.
To serve mcp-server-rt's output unchanged, pass `--stdio=mcp-server-rt` instead (one RT only). Tests: `npm ci && npm test`.

## Versions

Pinned in `package.json` and `package-lock.json`. To upgrade, change the versions in `package.json`, run
`npm install --package-lock-only --ignore-scripts` and `npm test`,
check the tools still work through `rt-compact` (it relies on RT's REST output, not mcp-server-rt's
internals), commit, and tag the commit with the mcp-server-rt version plus `-N` for rebuilds of the
same version (e.g. `0.3.0-2`). The tag's build is published as `ghcr.io/<owner>/<repo>:<tag>`.

## Licences

mcp-server-rt is GPL-2.0; its source is at https://github.com/bestpractical/mcp-server-rt, at the tag
matching the version in `package.json`. supergateway, node-html-markdown and the other dependencies
are MIT, ISC or BSD.
