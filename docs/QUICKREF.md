# Tinka quick reference

Enough for everyday board work; read the full guides only for the tasks at the
end. Paths are the portable layout, run from the project root; if `TINKA.md`
names others, use those.

## 1. Start and verify

```sh
node tinka/app/cli.mjs start --config tinka/local/config.json
```

Run it whenever you return to boards, even if an old URL answers; use the URL
it prints. Before sharing links, check that `URL/api/health` shows this
project's `configPath`, `boardsRoot` and `projectLabel`. If start moved to a new
port, tell the user. Never stop or reconfigure another instance. Offer an
announced update in one sentence; never set `update policy auto` without consent.

## 2. Calling tools

```sh
node tinka/app/cli.mjs tools call NAME --config tinka/local/config.json --json '{...}'
node tinka/app/cli.mjs tools describe NAME
```

Below, `NAME {json}` means that call (`--file payload.json` also works). Avoid
plain `tools list` (about 200 KB). Changing calls return `link` (`links` for
several items): give the user the link to exactly what changed. A `linkPath`
with `startCommand` means it saved but needs a verified URL: run `startCommand`,
check health, prefix `linkPath` with the printed URL.

## 3. Find or create a board

```
workspace.search {"query":"pricing","kind":"boards","limit":10}
board.get        {"boardId":"pricing-review"}
board.create     {"id":"pricing-review","title":"Pricing review"}
```

Use the board the user or project names, or the one holding related work. Add
`"parentBoardId"` to nest. Use this tool, not the CLI `board create` (in a new
project that makes a legacy folder). New boards have no `AGENTS.md`; read one only if it exists.

## 4. Register where files live (once)

Save work in the project (never temp, the app or `.tinka`) and register its
folder, relative to `design/boards/.tinka`:

```
workspace.update {"patch":{"resourceRoots":{"renders":{"path":"../../../renders"}}}}
```

Roots are added to existing ones; never reuse a root ID for another folder.
List them (read only):
`node -e 'console.log(require("./design/boards/.tinka/workspace.json").resourceRoots)'`

## 5. Add an item (real work only)

```
item.create {"boardId":"pricing-review",
 "item":{"id":"pricing-a","title":"Pricing A",
  "content":{"kind":"html","resource":{"rootId":"renders","path":"pricing/pricing-a-v01.html"}},
  "build":{"state":"review","message":"Ready for review."}},
 "placement":{"x":0,"y":0,"width":1028,"height":774,
  "presentation":{"mode":"panel","viewport":{"width":1000,"height":720}}}}
```

Result: `{"revision","result":{"itemId","boardId","placementIds"},"link"}`.

- Always pass `boardId`, or the item lands on no board.
- `kind`: `html`, `image`, `pdf`, `markdown`, `video`, `audio`, `file`, or `url`
  with `"url":"https://…"` instead of `resource`. Title-only ideas need none.
- Visual kinds default to 720 × 560. For a detailed design, declare its viewport
  and make the placement 28 wider and 54 taller to show it at full size; leave
  40–60 units between neighbours.
- Set your own `id`: a retry then fails with 409 instead of duplicating.
- Up to 20 images or PDFs per call (copied to `imports/`, IDs assigned):
  `files.import {"workspaceId":"W","targetBoardId":"B","targetPosition":{"x":0,"y":0},"paths":["/abs/a.png"],"operationId":"import-1","expectedRevision":N}`;
  `W` and `N` come from `workspace.view {"view":"header"}`.

## 6. Status

New items are `ready` unless you say otherwise. Keep it truthful:

```sh
node tinka/app/cli.mjs status --config tinka/local/config.json --board BOARD ITEM_ID building "Message"
```

The CLI takes `reserved`, `building`, `review`, `ready`. `item.update
{"itemId":"I","patch":{"build":{"state":"blocked","message":"…"}}}` also takes
`draft`, `complete`, `blocked`. `reserved`: slot claimed. `building`: in
progress. `review`: runnable, needs evaluation. `ready`: evaluated. Reserved and
building items cannot be opened; covers show only their title.

## 7. Drawing on the board

Intros, captions, checklists, callouts and status notes go here, never in an
item card. Colors are `palette:NAME` (such as `sage`, `gold`, `blue`) or
`#rrggbb`. Give an `id` to anything you will connect or edit.

```
text.create   {"boardId":"B","id":"intro","text":"## Round 1\n- [ ] Check phone width","x":0,"y":-200}
sticky.create {"boardId":"B","id":"note-1","text":"Review A first.","x":0,"y":800}
arrow.create  {"boardId":"B","from":{"decorationId":"note-1","side":"right"},"to":{"placementId":"P","side":"left"},"text":"Start here"}
```

Omit text `height`. Arrow ends are `{x,y}` or a side of a drawing or placement
(a `placementIds` entry, not an item ID). Also `sticker.create {"boardId","emoji","x","y"}`,
`region.create {"boardId","text","x","y","width","height"}`, `shape.create
{"boardId","shape":"diamond","text","x","y"}` (or `rounded`, `ellipse`,
`rectangle`), `container.create {"boardId","x","y","layout":"grid","children"}`.
Edit with `decoration.update {"boardId","decorationId","patch"}` or
`decoration.remove`; move many with `placement.arrange
{"boardId","placements":[{"id","x","y"}],"decorations":[{"id","x","y"}]}`.

## 8. Previews and board covers

```
item.update {"itemId":"pricing-a","patch":{"preview":{"resource":{"rootId":"renders","path":"pricing/pricing-a.png"}}}}
```

`"preview":null` clears it. A board's Home cover is its owner item's preview
(else a collage of its first tiles): preview the `ownerItemId` from `board.get`,
never `board.json`. Show the real work, cropped to what sets it apart; unbuilt
work gets no preview. At 25% zoom every tile should be distinguishable.

## 9. Versions and other boards

For a new HTML version save `name-v02.html` beside `name-v01.html`; the item picks
it up, so share the same link. To show an item on another board, `placement.reference
{"sourceBoardId":"A","placementIds":["P"],"targetBoardId":"B"}` shares its review;
`item.duplicate` makes an independent copy.

## 10. Pictures for the conversation

```sh
node tinka/app/cli.mjs item shot ITEM_OR_PLACEMENT_ID --config tinka/local/config.json --out /abs/shot.png --width 390
node tinka/app/cli.mjs board overview BOARD_ID --config tinka/local/config.json --out /abs/board-r01.png
```

Both need Tinka running and a Chrome-family browser; neither overwrites a file.
Send the picture with the link when the user may be away.

## 11. Comments

```sh
node tinka/app/cli.mjs inbox --config tinka/local/config.json
```

Check it when comments come up and before finishing. With
`A` = `{"id":"agent","label":"Agent","kind":"agent"}`, for each thread:

1. `feedback.setStatus {"threadId":"T","actor":A,"status":"working"}`
2. `feedback.list {"threadId":"T","includeBodies":true}`; `itemId`, `targetLabel`
   and any `refs` name the target.
3. Change the work, then `feedback.reply {"threadId":"T","author":A,"body":"What changed.","changes":[{"kind":"item","id":"pricing-a","boardId":"B","label":"Pricing A"}],"status":"addressed"}` (or `"question"`).
4. Never resolve or reopen a person's comment.

## 12. Mistakes the server will not catch

- A retried create with no `id` or `operationId` duplicates the item.
- `item.create` without `boardId` puts the item on no board.
- A misspelled path, temp file or missing root folder is accepted, then breaks.
- Pointing an existing root ID at another folder moves every item under it.
- Overwriting an HTML file instead of saving `-vNN`, a new item per version, or
  `duplicate` instead of `reference` loses rounds or splits review history.
- Recreating or renaming IDs detaches comments.
- Hand edits to `.tinka/`, legacy `board.json`/`rounds.json` or thread files
  bypass locking or are ignored.
- `item.update` replaces whole `build`, `review` and `content` objects; use
  `item.review` for note and star.
- Unfinished work left `ready`, invented previews, private paths in previews.
- Text between `tinka:start` and `tinka:end` markers is replaced on update.
- Links built from an old URL or port may open another project.
- After editing a commented Markdown file, run `document.reanchor {"itemId"}`.

## Read the full docs first for

PROTOCOL: init, migration, recovery ("Initialize, migrate and recover"); move,
archive, remove, delete ("Organization and review"); guarded edits ("Guarded
common saves", "Guarded structural edits (baseline version 2)"); paste and
guarded import ("Deferred cut and paste", "Clipboard images and dropped files");
anchors and highlights ("Relative point and document anchors", "Persistent text
highlights and editing controls"); legacy boards ("Legacy boards" to "Remove an
item"); HTTP ("HTTP and concurrent agents"). AGENT: show on parent ("Make the
work visible"); pinned comments ("Working your comment inbox"); containers,
groups, stacking ("Basic vs. advanced Tinka tools"); install and updates
("Install and upgrade"); old history in TINKA.md ("Moving old history out of
TINKA.md").
