# Fleet

Free fleet planning that runs in your browser. Plan which vehicle goes where each day, book vehicles off the road for servicing and repairs, and keep track of the items each vehicle carries, such as extinguishers, tyres and first-aid kits.

**Open it:** https://civildigitalsolutions.github.io/FleetFree/

There are no accounts, no server and no subscription. Your fleet is kept on your own computer: in a folder you choose, such as a SharePoint or OneDrive folder your team shares, and in the browser's own storage. Fleet's page has a security policy (`connect-src 'none'`) that stops it from sending data anywhere, and the tests check that no code tries to.

## How a team uses it

| Who | What they do | What they need |
| --- | --- | --- |
| The fleet team (a handful of planners) | Open the same **team folder** in Fleet and edit the plan | Edit access to the folder, synced to their computer; Edge or Chrome |
| Everyone else (any number) | Open **Fleet-plan.xlsx** from SharePoint, Teams or OneDrive | View-only access to that one file |

1. Make a folder for Fleet in a SharePoint document library, or a OneDrive folder you share, and give the fleet team edit access.
2. Each planner syncs it to their computer: **Sync**, or **Add shortcut to My files**. Then right-click it in File Explorer and choose **Always keep on this device**.
3. The first planner opens Fleet, chooses **Open a team folder**, picks the folder and starts the fleet. Everyone else opens the same folder.
4. One planner is the **publisher**: their Fleet writes `Fleet-plan.xlsx` into the folder a short while after changes stop. Share only that file with viewers, as view only. Change the publisher, the file name and how many weeks it covers under **Team and publishing**.
5. To save the spreadsheet somewhere else, the publisher chooses **Choose where to save it…** under Team and publishing. That can be a SharePoint library or Teams channel folder that viewers can open but not change, kept apart from the team folder. Fleet keeps that file up to date from then on.

The chosen place is kept in the publisher's browser, on their computer only. If someone else becomes publisher, their Fleet saves to the team folder until they choose a place. After a browser restart, Edge or Chrome may ask for permission again: Fleet shows an **Allow** button at the top of the screen.

In **This browser only** mode there is no team folder, so the spreadsheet is published only once you choose where to save it.

**How often it writes.** The publisher's Fleet updates the spreadsheet once changes have stopped for about a minute, and at most every 3 minutes; Sync and publish now does it at once. A publish that would change nothing in the spreadsheet is skipped, so the file is only rewritten when it says something new. Each rewrite restarts OneDrive's upload, so fewer of them reach SharePoint sooner. Viewers should open the file in Excel for the web in **Viewing** mode: a copy open for editing can hold up OneDrive's upload, and an open copy never redraws, so reopen it to see a new version.

**Sync and publish now** asks again for permission to write a file you chose, if the browser has forgotten it, then says which file it wrote, where and when. While a publisher has chosen their own place to save the spreadsheet, the copy in the team folder is not updated from their computer.

**Backup publishers.** Add one or more under Team and publishing. If the publisher's Fleet is closed, the first backup's Fleet publishes once a change has waited 10 minutes for the spreadsheet (the second backup's after 20, and so on), so two computers never write it at once. Any publisher or backup can press **Sync and publish now**: it reads everyone's latest changes, merges them, then updates the spreadsheet.

**Publishing is automatic, but needs a publisher's Fleet open.** There is no server, so with every publisher's browser closed nothing publishes. Changes made then appear in the spreadsheet as soon as a publisher or backup opens Fleet. Installing Fleet as an app and keeping it open on a computer that is on all day (a planning office PC, say) as a backup publisher keeps the spreadsheet current.

**Which weeks it shows.** The spreadsheet always shows this week, Monday to Sunday, plus the number of whole weeks before and after that you choose. Team and publishing shows the dates that covers today, and they move on by themselves each Monday.

## The tracker

**Tracker** shows a row per vehicle, with what needs tracking in the columns instead of days: location, identifier, this week's mileage, the latest reading, the mileage its next service is due at, miles to that service, and the dates for the next service, brake fluid, MOT, charcoal canister, red fire bottle, green fire bottle, an other date of your own (with what it is for), and PNC report renewal, then notes. Type in any cell and it is saved.

- **Miles to service** counts down from the latest mileage to the service mileage. Under 1,000 miles the vehicle is flagged amber, here and on the plan; at or past it, red.
- **Dates** due within 30 days are amber; overdue dates are red. *Needs attention* shows only vehicles with something amber or red.
- **Weekly mileage.** Record each vehicle's odometer once a week in the Mileage column; Enter moves down to the next vehicle. The last 4 months of weekly readings show in columns beside it, each with the miles used that week underneath, and can be filled in or corrected where they are; untick *Show the last 4 months of weekly mileage* to hide them. Pick an earlier week to fill in one that was missed. Fleet keeps every week, so each vehicle has a history of use: click its fleet number for the weeks, miles used each week and its weekly average. A reading lower than an earlier week's is pointed out.
- **On the plan**, clicking a vehicle opens its details, where you can add notes, record this week's mileage and set its service mileage.
- The Tracker and the weekly mileage are in the full export; the published spreadsheet has the Tracker without notes, identifiers or restricted vehicles.

Vehicles have an **Identifier** (your own reference, such as a call sign or asset number) and a **Location**, in place of the VIN. A VIN already entered shows as the identifier.

## Off the road

Anyone in the team marks a vehicle off the road: **Off road → Mark a vehicle off the road**, or **Mark off the road** from a vehicle on the plan. Choose the vehicle, the reason and the days. Before you confirm, Fleet says how many planned days it takes, whether the team drops below its minimum, and whether it overlaps another booking or routine work falls in a lockdown. It goes onto the plan straight away; there is no approval.

When the vehicle is back, open the booking and press **Back on the road**. The plan gets back what it had on those days, except any day someone has changed since. Every booking keeps a history of who marked it and who put it back. The badge on Off road counts the vehicles off the road today.

## Saving

Every change is saved by itself: first in the browser at once, then to the team folder a second or so later. The dot in the header shows where your changes are:

- **Green, Saved:** everything is written to the team folder (or, in browser-only mode, saved in this browser).
- **Amber, Saving…:** your latest changes are safe in this browser and on their way to the folder.
- **Red, Not saved:** the folder could not be written to, perhaps because OneDrive is paused. The changes are safe in this browser, and Fleet tries again every 15 seconds. Click the dot to try now.

## Importing spreadsheets

An import goes in three steps. Fleet reads the file and shows every row: what it will add or change, what is already right, and any problems, marked in red against their rows. You then tick that everything you expect from the sheet is there. Finally, Fleet asks once more, and offers to download a backup first. A file with any problem in it imports nothing, so a sheet is never half imported.

## How much it keeps

Fleet keeps everything: every plan cell, item and booking, for as long as you use it. Measured with 300 vehicles and every day planned:

| | 1 year | 3 years |
| --- | --- | --- |
| Plan cells | 109,200 | 327,600 |
| Snapshot file | 6 MB | 18 MB |
| Opening the fleet | 0.2 s | 0.7 s |
| Showing 4 or 13 weeks of plan | under 0.1 s | about 0.1 s |
| Writing the viewers' spreadsheet | 0.1 s | 1 s |

A year or two in one fleet is comfortable. Each change file stays small however long you run, because the snapshot takes in the old changes.

## The year-end archive

Once a year is over, archive it: Team and publishing → **Archive old plan days…**. Everything in the plan and postings before the date you choose moves into two files in the team folder's `Archive` folder:

- `archive-<from>-to-<to>.json`, which Fleet reads, so archived days still show on the plan, greyed out and read-only;
- `archive-<from>-to-<to>.xlsx`, the same days as a spreadsheet for people, with the plan, postings and a key.

Those days then leave the live fleet on every computer, so it stays as quick as it was in its first year: archiving 2025 from a fleet holding 2025 and 2026 took half a second and halved the snapshot, from 12 MB to 6 MB. Vehicles, items, off-road bookings and set-up stay in the live fleet. The last 90 days always stay live, archived days can no longer be changed, and Fleet offers to download a backup first. A change someone made offline to a day that has since been archived is dropped when it arrives.

In **This browser only** mode the archive is kept in the browser and both files are downloaded for you to keep.

The published spreadsheet holds the plan, today's postings, off-road bookings and items due. Private plan codes show as `*`, and vehicles marked restricted lose their registration and details.

**Try it alone first** with **Try it in this browser only**. That fleet lives in this browser's storage. You can move it into a team folder later under Team and publishing.

## How the team folder works

Each person's changes go in their own file, `changes-<you>.json`, which only they write. Everyone's Fleet reads the others' files and merges them field by field. Because no two people ever write the same file, OneDrive never makes "conflict copies".

```
Fleet team folder/
  fleet-team.json          which fleet this is
  changes-ann-x7k2.json    Ann's changes
  changes-bob-p9q4.json    Bob's changes
  snapshot-….json          everything up to a point, written by the publisher
  Fleet-plan.xlsx          the read-only copy for viewers
```

- Colleagues' changes appear when OneDrive syncs them, usually within a minute. Fleet checks the folder every few seconds while it is open, and when you come back to the tab.
- If two people change the same thing within a couple of minutes, the later change wins, and both people are told. Either of them can put the other version back.
- The publisher's Fleet also writes a snapshot now and then, so the change files stay small.
- Your own changes are kept in the browser as well. If the folder cannot be written (say OneDrive has paused), nothing is lost: Fleet saves them when it can, and says so in a banner meanwhile.

[docs/team-folder.md](docs/team-folder.md) goes into the details: merging, snapshots, and what happens when things go wrong.

## Browsers

- **Team folders:** Microsoft Edge or Google Chrome on Windows, macOS, Linux or ChromeOS. They use the File System Access API, which Firefox and Safari do not have.
- **This browser only:** any modern browser.
- Fleet works offline once it has been opened.

## Backups

**Download a backup** in the menu saves the whole fleet as one file. **Start from a backup** on the first screen makes a new team folder from it. SharePoint's own version history also keeps earlier copies of every file in the team folder.

## Limits

- Fleet is built for a team of up to about 10 people editing, and a fleet of a few hundred vehicles.
- There is no sign-in. Anyone with edit access to the folder can change anything, and every change records who made it. The folder's own permissions are the security.
- Off-road bookings need no approval. Anyone marks a vehicle off the road and it goes straight onto the plan; each booking's history shows who did what.

## Working on Fleet

There is no build step. The site is the files in this repository.

```
npm test        # node 22 or later
npm start       # http://localhost:8080
```

- `js/data/` holds the change log, merging, the team folder and the in-browser API.
- `js/views/` holds the screens.
- `js/sheets/` reads and writes Excel and CSV files, with no libraries.

Pushing to `main` runs the tests and publishes to GitHub Pages (`.github/workflows/pages.yml`).

For a release, raise the version in both `package.json` and `js/version.js` (a test checks they match). The app shows it next to its name, and the menu adds the build, which is the commit it was published from.
