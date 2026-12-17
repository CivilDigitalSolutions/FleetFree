# The team folder

How several people edit one fleet through a folder that OneDrive or SharePoint syncs, without a server and without overwriting each other.

## The problem

OneDrive syncs whole files. If two people save the same file before it has synced, OneDrive keeps both copies and leaves someone to choose between them, so one person's work ends up in a "conflict copy". A shared fleet file would hit this every time two planners worked at once.

## The answer: one file per person

Nobody writes anybody else's file.

| File | Written by | Holds |
| --- | --- | --- |
| `fleet-team.json` | whoever started the fleet, once | the fleet's id and name |
| `changes-<member>.json` | that member only | that person's changes, in order |
| `snapshot-<id>.json` | the publisher only | the whole fleet as of some point |
| `Fleet-plan.xlsx` | the publisher only | the read-only copy for viewers |

A member id is the person's name, made URL-safe, plus four random characters, for example `ann-smith-x7k2`. It is stored in the browser for each fleet, so it stays the same each time they open it.

### A change

Each save adds operations to your own file:

```json
{ "seq": 41, "at": "2026-12-17T09:30:12.004Z", "by": "ann-smith-x7k2", "what": "plan.set",
  "changes": [["alloc", "1734000000123|2026-12-18", { "code": "S" }]] }
```

Each operation sets fields on records, identified by collection and key. Nothing is ever deleted outright: removing a vehicle sets `deleted: true`, and clearing a plan cell sets `code: null`. Without a delete, there is nothing for a late-arriving change to bring back to life.

### Merging

To build the fleet, each person's Fleet:

1. starts from the newest snapshot;
2. takes every operation, from every change file, that the snapshot does not already include (`seq > snapshot.upTo[author]`);
3. applies them in order of time, then author, then sequence number, so every computer gets the same answer.

Merging is field by field: Ann changing a vehicle's team and Bob changing its registration both stick.

### Clashes

If two people set the same field to different values within two minutes of each other, the later one wins. If one of them is you, Fleet shows a note saying what happened, with a button to put the other value back. That button is just another change, so it syncs like any other.

## Snapshots

Change files would grow for ever, so the publisher's Fleet writes a snapshot: the whole merged fleet, plus how far through each person's file it goes. It does this after 400 operations, 4,000 changed records or 7 days, whichever comes first. Each snapshot has a generation number one higher than the last, and Fleet uses the highest one.

You only remove operations from your own file once a snapshot includes them **and** they are more than 14 days old. Someone who has been offline for a week can still sync: their file, and the snapshot, both still hold everything they need.

## Publishing for viewers

The publisher's Fleet writes `Fleet-plan.xlsx` 15 seconds after changes stop, and no more than once a minute. The file covers this week, the weeks before it and the weeks after it, as set under Team and publishing. It has these sheets:

- **Plan**
- **Today**
- **Off road**
- **Items due**
- **Key**
- **About**, which says when the file was published and by whom.

Private codes show as `*`. Restricted vehicles keep their fleet number and team, but lose their registration and details, and their bookings and items are left out.

The publisher can choose to save it somewhere other than the team folder, under Team and publishing (Edge and Chrome only). Fleet then writes to the file they picked, for example in a library viewers can only read. Browsers only let a page write to a file the person picked, and that permission can't be shared, so the choice belongs to the publisher's own computer. If permission lapses after a restart, Fleet stops publishing and shows an **Allow** button until someone clicks it. If the file is moved or deleted, Fleet says so and waits for a new choice.

If the file is open in Excel on the publisher's own computer, Windows locks it. Fleet tries again a minute later and says so at the top of the screen.

## When things go wrong

- **OneDrive is still syncing a file.** A half-written file does not parse, so Fleet skips it and reads it on the next check.
- **The folder cannot be written.** Your changes stay in the browser's storage (IndexedDB). Fleet shows a banner and tries again every 15 seconds. When you next open the fleet, any changes still in the browser are written out first.
- **Someone clears their browser data.** Their changes are already in their change file in the folder. On their next visit they are asked their name again, and join as a new member.
- **Someone deletes a file in the folder.** Restore it from the SharePoint recycle bin or version history. A backup from the menu also restores the whole fleet into a new folder.
- **The publisher's computer is off.** A backup publisher's Fleet steps in once a change has waited 10 minutes (20 for the second backup), judged by the spreadsheet file's own modified time. Snapshots stay with the publisher, so they still have one writer.
- **Archive.** The `Archive` folder holds year-end archives (`archive-….json` and `.xlsx`). Fleet reads them only to show archived days; leave them where they are. Archiving writes the files first and only then tells everyone to drop those days, so a failed write loses nothing.
- **The publisher leaves.** Anyone can choose a new publisher under Team and publishing.

## Why not edit one Excel file together?

Excel co-authoring merges cell by cell, but it knows nothing about a fleet. It cannot keep two bookings off one vehicle, check that a team still has enough vehicles available, or put the plan back as it was when a vehicle comes back on the road. With Fleet, each person's edits still pass through Fleet's own checks. The spreadsheet is only ever an output.
