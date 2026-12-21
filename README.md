# Tree App

A simple app for one tree-service company: clients, a map of every house, the
schedule, clocking in, estimates and printable invoices. Everyone signs in with
a username and password, as **owner**, **supervisor** or **crew**.

| Screen | What it does |
|---|---|
| Home | Today's projects, jobs waiting for an estimate, jobs waiting for an invoice. Crews see their own day, with Directions, Start and Mark done. |
| Clients | Search hundreds of clients by name, address or phone. Each client shows their addresses, services, jobs, photos and invoices. |
| Jobs | Open in a window in the middle of the screen (full screen on phones): the steps from request to done, price, crew, notes and photos. Crews can add photos to their own jobs. |
| Map | Every house. Pins are red (request), orange (in process) or green (all good), or colored by service. Filter by service (Tree work, EAB injections, Lawn…). Street or satellite view, with a list of what's in view. |
| Schedule | A week (who goes where each day) or the whole month at once. The office can drag a job to another day. |
| Stats | Money invoiced and collected, work done by service, and everyone's hours. Office only. |
| Settings | Your account. The owner also runs the **Invoice editor** (company details, messages, payment and terms printed on invoices and estimates, with a live preview), the **Price list** (e.g. EAB injection, $9 per inch, $150 minimum; supervisors can read it), the team and crews, services, data import, spreadsheet export and backups. |

Who can do what:

| | Owner | Supervisor | Crew lead | Crew |
|---|:-:|:-:|:-:|:-:|
| Today's jobs, clock in/out, directions, call, "On my way" text | ✓ | ✓ | ✓ | ✓ |
| Start and finish jobs, add notes and photos | any job | any job | any job | their jobs |
| See the whole team's schedule and map | ✓ | ✓ | ✓ | |
| Add a new lead from the field | ✓ | ✓ | ✓ | |
| Clients, estimates, prices, scheduling, invoices | ✓ | ✓ | | |
| Stats and hours for everyone | ✓ | ✓ | | |
| Reset passwords for crew and crew leads | ✓ | ✓ | | |
| Team, roles, company settings, services, import and backup | ✓ | | | |

Crew and crew leads never see prices, invoices or company money. The same table
is in the app under **Settings → Team and crews**.

Work moves through four stages, named the way ArboStar and Jobber do:
**Lead** (new request, needs an estimate) → **Estimate sent** (waiting for the
client) → **Active** (approved, scheduled, being worked or waiting on payment)
→ **Customer** (nothing open). Map pins and client statuses use these colors:
red, purple, orange and green.

## Employee accounts

Employees can select **Request an account** under Sign in and enter their first
and last names. This sends an unverified name to the owner. The owner can
follow the Home notification or open **Settings → Team and crews**. Verify
the person before selecting **Review**, then set their username, role and
password. Give the employee their sign-in details privately. **Dismiss**
removes a request. **Add employee** creates an account without a request.

**Forgot password?** on the sign-in screen asks for a new password. The request
shows up for the owner and supervisors in **Settings → Team and crews** (and on
Home). The owner can reset anyone; a supervisor can reset crew and crew leads.
Setting the new password signs that person out everywhere and clears the request.
The answer on the sign-in screen is the same whether or not the username exists.

These changes require migrations 0003 and 0005 to 0008 (0008 adds the price list). Apply local migrations with
`npm run db:local` when updating an existing checkout. Apply remote migrations
before deploying the updated Worker.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22 or newer. Then, in this folder:

```bash
npm install
```

```bash
npm run db:local
```

```bash
npm run dev
```

Open http://localhost:8787. The first visit asks you to set up the company and
the owner account. The local copy keeps its data in `.wrangler/` (not uploaded to GitHub).

`npm run dev` rebuilds the app every time you save a file. Reload the page to see the change.

To check the server, start `npm run dev` on a fresh database, then in a second terminal:

```bash
npm test
```

## Stats → Money Map

Apply migration 0004 before running this version. Use `npm run db:local` for
local development and `npm run db:remote` before a future deployment.

The office can select a due window or overdue age to open individual invoices.
Ready to invoice shows completed job values before any progress billing. Check
prior charges before creating the final invoice. Period filters only change
business activity. Billed revenue excludes identifiable tax and deposits.
Collections follow payment dates and include refunds. Only the owner can
manage expenses, see fees and net cash flow, or export detail rows to CSV.
Cash flow covers recorded entries only.

## Move your data from the old app

1. In the old app open **Settings** and choose **Download full backup (.json)**.
2. In this app (as the owner) open **Settings → Import and backup** and choose that file.
3. Check the preview: who's who on the team, and whether to copy the company details. Then press **Import everything**.

It brings over clients, addresses (with their map spots), jobs, open estimates and
requests, plant-health visits, invoices, payments, processing fees, expenses, clocked shifts and crews.
Older imports require the original backup to recover transaction details.
Back up current data and review changes first, since a reimport updates matching
records. Undated payments reduce balances but have no activity period.
Importing the same file again updates instead of duplicating.
Afterwards, give your team passwords in **Settings → Team and crews**.

## Put it online (Cloudflare)

The app runs on Cloudflare Workers with a D1 database (the free plan is enough for a small company).

1. Sign in: `npx wrangler login`
2. Create the database: `npx wrangler d1 create tree-app`. Paste the `database_id` it prints into `wrangler.jsonc`.
3. Create the tables: `npm run db:remote`
   and the photo storage: `npx wrangler r2 bucket create tree-app-photos`
4. Pick a setup code only you know: `npx wrangler secret put SETUP_KEY`. Online, the app refuses to be set up without one, so nobody else can claim the owner account first.
5. Publish: `npm run deploy`. Open the address it prints and set up the company (it asks for the setup code).

Passwords are protected with strong hashing, which takes more computer time than the free Workers plan allows per request. If signing in fails online, switch to the Workers Paid plan ($5 a month).

Run `npm run deploy` again to publish changes. Run `npm run db:remote` when a new file appears in `migrations/`.

## Working on it together

Both of you work on your own computer and share changes through GitHub:

1. Before you start: `git pull` (get your partner's changes). If the pull added
   files in `migrations/` or changed `package.json`, run `npm install` and
   `npm run db:local` once.
2. Make your changes and try them with `npm run dev`.
3. Save them: `git add -A` then `git commit -m "What you changed"`.
4. Share them: `git push`.

If you both changed the same lines, Git stops and asks which version to keep.

## How it's built

- `app/`: the app people use. Plain JavaScript and CSS, no framework. `npm run build` bundles it into `dist/`. The whole app is about 73 KB gzipped; the first screen loads about 40 KB of it, plus a 30 KB font that's downloaded once.
- `src/`: the server (Cloudflare Worker): sign-in, permissions, and saving. Every rule about who can see or change what is checked here, not only in the app.
- `migrations/`: the database tables.
- `tests/api.test.mjs`: end-to-end checks of sign-in, roles, saving, clocking and import.

Photos are shrunk on the phone before they're sent (about 1600 pixels, usually 200–400 KB) and kept in Cloudflare R2, with a small copy for the grids. Crew can view photos on their assigned jobs. The office can also view client photos.

Open tabs keep a copy in memory for quick navigation. Changes reach everyone within 30 seconds, or right away when the app comes back to the front.

Outside services:

- Map tiles come from OpenStreetMap (streets) and Esri (satellite).
- New addresses are looked up with OpenStreetMap's Nominatim, so the street address is sent to them. If an address can't be found, use **Set on map** on the client page.

### What stays on a phone
An open tab can show the last synced records during a signal loss. Opening or
reloading the app requires a connection and a valid session. Saves, clock
changes and photo uploads also require a connection. Sign out before sharing
a device and use a device screen lock. Crew sync replaces the assigned records
on changes, including when an assignment is removed. Free-text notes and
photos on assigned work are visible to crew, so keep prices out of them.

### Owner backups
In Settings → Import and backup, save the ZIP on a trusted computer. It
contains records.json and both R2 object paths (f/ and t/) for each active
photo. Keep a protected copy outside Cloudflare. JSON alone omits the images.
For large exports use desktop Chrome or Edge. The ZIP is a data export, not
a database restore. It excludes passwords and sessions. Keep D1 recovery
available and test recovery on a separate database and bucket before launch.
The importer reads only the old app's full backup (.json).
