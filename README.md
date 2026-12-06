<div align="center">

<img src="assets/logos/openinbox-icon-1024.png" width="88" alt="">

# OpenInbox Plus

**Self-hosted team email on your own domain. Free, private, and it runs in your own Cloudflare account.**

[![Based on OpenInbox](https://img.shields.io/badge/based_on-OpenInbox-6366f1?style=for-the-badge)](https://github.com/sums001/OpenInbox)
![Cloudflare Workers](https://img.shields.io/badge/runs_on-Cloudflare_Workers-f38020?style=for-the-badge&logo=cloudflare&logoColor=white)
![Tests](https://img.shields.io/badge/tests-134_passing-22c55e?style=for-the-badge)

[What's new](#what-we-changed) · [Phone layout](#the-phone-layout) · [iPhone app](#the-iphone-app) · [Deploy](#how-changes-go-live) · [Develop](#work-on-the-code) · [Backups](#backups)

<br>

<img src="assets/antonis/phone-inbox.jpg" width="23%" alt="Inbox on a phone">
<img src="assets/antonis/phone-newsletter.jpg" width="23%" alt="A newsletter that fits the screen">
<img src="assets/antonis/phone-intercom.jpg" width="23%" alt="Writing an Intercom message">
<img src="assets/antonis/phone-dark.jpg" width="23%" alt="Inbox in dark mode">

</div>

<br>

## What this is

OpenInbox Plus is an extended version of [OpenInbox](https://github.com/sums001/OpenInbox), a free email server that runs on Cloudflare. I run it in production for my own mail and for a five-person team's mail, on computers and in a native iPhone app.

I started from the original project in November 2026. Since then, I have added many features on top of it. I also bring in the original project's updates by hand, so I get its fixes too.

> [!NOTE]
> The original README, with the full guide for new installs, is now in **[UPSTREAM-README.md](UPSTREAM-README.md)**. This README is about my version.

## What we changed

These are the changes on top of the original OpenInbox. The numbers point to the pull requests in this repo.

### Talking to each other: Intercom

- **Intercom** is internal mail between the inboxes on this server, like WinguSuite. It never leaves the server, so it doesn't count against the sending limit. (#2)
- **Every inbox has its own Intercom folder.** It holds the Intercom messages that the inbox sent and received. (#4)
- **Intercom also shows up in the Inbox**, so you don't miss it. (#5)
- **A small walkie-talkie icon** marks every Intercom message, in the lists and in the menu. (#6)
- **Intercom works in the iPhone app too.** On a phone, a simple **Email | Intercom** switch sits at the top of the composer. (#18)

### People and inboxes

- **Nicknames.** An admin can give each person a nickname. People can sign in with it, and you can type it in the To field of an Intercom message. (#3)
- **Inbox colors.** An admin picks a color for each inbox, and that color shows in the menu and on every message. (#11)
- **"All inboxes" works with any number of inboxes.** The original broke with 6 or more and showed an empty inbox. (#9)
- **A tidier menu.** Inbox groups start closed, every message shows a tag for its inbox, empty folders explain themselves, and a list that fails to load says so. (#10)

### The phone layout

On phones, the whole mail app changes to a layout made for touch. I took ideas from Gmail and Apple Mail. On a computer, it looks the same as before. (#17)

- **Swipe a message** right to archive it or left to delete it, with an **Undo** button. You can choose what each swipe does: Archive, Delete, Read/unread, **Snooze**, Star, or nothing. (#17, #21)
- **Hold a message** to select several, then act on all of them at once.
- **Pull down** to refresh, and use the floating **Compose** button.
- **Read and write in full screen.** Wide newsletters shrink to fit the screen instead of being cut off, on computers too.
- **Search** opens its own screen with recent searches and quick filters.
- **It's fast.** The editor loads only when you write, so the mail screen is about 4× smaller. Messages start loading when your finger touches them.
- **Your avatar** opens a menu with the theme, your signature, swipe settings, Admin and sign out. (#21)

### Calendar invites

- **Invites show as a card**, with the date, time, place and organizer, instead of a file called invite.ics. Times show in your own time zone. (#39)
- **Accept, Maybe or Decline** sends the organizer the same answer that Gmail or Outlook would send, so it shows up in their calendar. You can change your answer later.
- **Add to calendar** puts the event in your own calendar. In the iPhone app, this needs build 8 or newer.
- **Cancelled events** get a red banner, so you know not to go.

### Everyday mail

The original already had undo send, snooze, filters and unsubscribe. These changes make them easier to use. (#41)

- **Unsubscribe in one tap.** Newsletters show an **Unsubscribe** button next to the sender. It asks first, then remembers that you did it.
- **Choose how long Undo send waits:** 5, 10, 20 or 30 seconds. It's in Settings → Appearance, or under your avatar on a phone. It starts at 10.
- **Filter messages like this.** In a message's **⋯** menu, this opens a new filter that already has the sender in it.
- **Snooze several at once until any date.** On a phone, select some conversations, then go to **⋯** → **Pick date and time…**.

### Ideas from WinguMail, part 1

These come from a list of WinguMail features we compared against. (#42)

- **Every email has its own mail ID**, like `OI-3DHV3-VR4CE`. It never changes. Find it under **to me** in a message, or with **⋯** → **Copy mail ID**. Paste it into search to find that email, even in Trash.
- **Saved searches.** Search for something, then press **Save search**. It stays in the menu, one click away.
- **Reminders with a note.** Press the bell in a conversation, pick a time and write a note, like "Pay invoice 42". The mail stays where it is. When it's time, it shows up in **Reminders** with a count, and the note shows at the top of the conversation.
- **Attach from email.** In the composer, the second clip button lists the files in your mail. Pick some, and they're added without downloading or uploading them again. This works across your inboxes.

### Ideas from WinguMail, part 2

(#43)

- **Link conversations.** Tie related mail together as one case, like an invoice, its shipping email and a support ticket. Press the link button in a conversation and search for the other one (words, sender or a mail ID). The links show at the top of both conversations. You only see links to mail you can open.
- **Personal labels.** On a shared inbox, tick **Only me** when you make a label. Nobody else sees it or what you put it on. A small lock marks it.
- **Custom fields.** Give an inbox its own fields, like **Status** (New, Waiting, Done) or **Ref** (any text), in Settings → Fields. Set them at the top of each conversation, and find them with `field:Status=Waiting`.

### Ideas from WinguMail, part 3: working as a team

These matter on shared inboxes, where several people read the same mail. (#44)

- **Read and unread per person.** On a shared inbox, if Maria reads a mail, it stays unread for you until you read it. Mail that was already read when this arrived counts as read for everyone.
- **"Someone is replying."** If a teammate is writing a reply to the conversation you're looking at, a yellow bar says so, so you don't both answer. It also shows who else is looking at it.
- **History.** The clock button (or **⋯** → **History** on a phone) shows what happened to a conversation: who opened it, replied, forwarded, moved, labeled or assigned it, and when. It also says how many earlier conversations you had with the sender. Personal labels never show up there.
- **Team reports.** Admin → **Reports** shows, for the last 7, 30 or 90 days, how much mail came in and went out, how fast it got a first response, and what's still waiting, per inbox and per person.

### Ideas from WinguMail, part 4: store mail once

(#45)

- **The same email in several inboxes is stored once.** If one email goes to two of your addresses (or an Intercom message goes to several people), each inbox still has its own copy to read, file and label. But the original email, with its attachments, is kept only once. It's deleted when the last inbox deletes its copy.

### On a computer (and dates on phones)

- **Hide the menu.** The panel button next to the OpenInbox logo (or the **[** key) hides the menu on the left, and shows it again. The browser remembers your choice.
- **Dates and times** in the list and in a conversation show as `12/11/2026, 9:07 PM`, for every message, note and draft, on phones too. The mail ID sits under the time. Click or tap it to copy it.

### Ideas from WinguSuite, part 5

(#52)

- **Reply templates.** Write a reply you send often, then use the page button in the composer (next to the paperclip) → **Save this message as a template**. Next time, pick it from the same button. On a shared inbox you can share a template with the whole team. Manage them in Settings → Templates.
- **Filters with several labels.** A filter can now add as many labels as you like.
- **Print.** A message's **⋯** menu has **Print** (on computers). It's recorded in the history.
- **Who did what, on every message.** On shared inboxes, each message shows "Read by Maria · Replied by Bob · Printed by Bob".
- **"Someone is replying" from phones too.** A teammate writing a reply on their phone now shows up as writing, not just looking.
- **Earlier emails in History.** History now lists the earlier emails to and from the same person. Click one to open it.

### Ideas from WinguSuite, part 6: folders

(#53)

- **Your own folders.** In Settings → Labels, choose **Folder** and give it a name. On a shared inbox, tick **Only me** for a private folder. Folders show in the menu under **Folders**.
- **Move to folder** with the folder button in a conversation, or select several conversations first. A conversation leaves the Inbox and sits in one folder at a time. **Back to Inbox** takes it out again.
- Filters can move mail into a folder, and search finds it with `in:Invoices`.

### Ideas from WinguSuite, part 7: one email, one row

(#54)

- **The same email in several inboxes shows once.** In All inboxes and in search, an email that reached two of your inboxes is one row, with a tag for each inbox. Archive, delete, read or snooze it once, and every copy follows. The conversation says **Also in sales@…**, and you can click it to open that copy. Each inbox on its own still shows its own copy.

### Part 8: alerts, a weekly report and more

(#55)

- **The Unified inbox number counts an email once.** If the same email reached two of your inboxes, it adds 1, not 2.
- **Templates fill in names.** Write `{first name}`, `{name}`, `{email}`, `{my name}`, `{my first name}` or `{date}` in a template. When you insert it, OpenInbox puts in the person you are writing to, your name and today's date.
- **"Waiting too long" alerts.** In Admin → Inboxes, open a shared inbox and pick **Alert when nobody has replied after** (1 to 48 hours). If an email waits that long, the person it is assigned to gets an Intercom message with a link. If nobody has it, everyone in the inbox gets one. Each email sends one alert at most.
- **A weekly report.** Every Monday morning, owners and admins get an Intercom message with last week's numbers per inbox and per person. Turn it off in Admin → Settings, or send it now from Admin → Reports.
- **Folders inside folders.** When you make a folder in Settings → Labels, pick **Inside** to put it in another folder. The menu and the Move menus show them as a tree.

### Fix: the signature stays when you type

- **Your signature no longer disappears.** Before, clicking into a new email and typing could wipe out the signature, so it was never sent. Now the signature stays under what you write, and clicking on it or below it puts the cursor above it. Plain-text copies of your emails include the signature too. Designed signatures (with small icons) also look right while you write, not squeezed. Write `{email}` in a signature where your address goes, and it becomes the address you are sending from, so one signature fits every inbox.

### Keeping it safe

- **Weekly backups.** Every Sunday, GitHub saves the mail database to my private storage on Cloudflare. [BACKUP.md](BACKUP.md) explains how to restore it. (#13, #14)
- **Restore test.** An hour after each backup, GitHub loads it into a throwaway copy and checks it, so I know the backups really work. (#30)
- **Checks and updates.** Every pull request runs all the checks. Each Monday, GitHub suggests library updates as pull requests, and they run the same checks. (#33)
- **Up to date with the original project.** In November 2026, I brought in its security fixes: no reusing a 2FA code, one-time recovery codes, safer signatures, and no lockout from a known network. I also got sender logos and better signatures. (#20)

### Tried and removed

- **Push notifications.** I built them for the iPhone app, then decided I don't want them, so I removed the code. (#1, #12)

> [!TIP]
> The full technical list, with file names, is in `CLAUDE.md` under "Local changes on top of upstream".

## The phone layout

<p align="center">
<img src="assets/antonis/desktop.jpg" width="96%" alt="The same app on a computer, with the list and a newsletter side by side">
</p>

The phone layout turns on by itself on any screen narrower than 768 pixels. It works in Safari, and it's what the iPhone app shows. A computer gets the layout above.

## The iPhone app

**Antonis Mail** is my own iPhone app for this server. It lives in a separate repo and is installed with TestFlight. It's not on the App Store.

- The app shows this web app in a native frame. So when I change something here, the app gets it the next time it opens, without a new build.
- **Only in the app:** your last inbox appears instantly while it refreshes, your phone gives small haptic taps, and Face ID locks the app (from build 7).

> [!IMPORTANT]
> Keep `AntonisMail/` and the version number in the app's user agent (now `AntonisMail/1.1`). This server uses them to turn on the app-only features.

## How it works

Everything runs in my own Cloudflare account. No other company holds my mail.

| Part | What it does |
| --- | --- |
| **Cloudflare Email Routing** | Receives mail for antoniossigalas.com and hands it to the Worker |
| **The Worker** (`openinbox`) | Runs the web app, the API, incoming mail and timed jobs |
| **D1 database** (`openinbox`) | Stores inboxes, messages, users and settings |
| **R2 storage** (`openinbox-mail`) | Keeps attachments and the weekly backups |
| **Resend** | Sends outgoing mail (free plan: 100 a day, 3,000 a month) |

## How changes go live

When a change lands on `main`, Cloudflare builds and deploys the Worker by itself (Workers Builds). The database updates itself on the first request after a deploy.

> [!CAUTION]
> **Never click the "Deploy to Cloudflare" button** in the original README. It creates a second, separate mail server.

> [!TIP]
> Sometimes a deploy fails at the very end with *"binding DB of type d1 failed to generate"*. That isn't a code problem. Go to Cloudflare → Workers & Pages → openinbox → Deployments → **⋯** → **Retry build**.

## Work on the code

You need Node.js 22 or newer.

```bash
npm ci
npm run dev:mock      # terminal 1: fake Cloudflare and Resend on :8790
npm run dev           # terminal 2: the app on http://localhost:5173
```

The first time, create a `.dev.vars` file and set up the local database. [UPSTREAM-README.md](UPSTREAM-README.md#development-setup) has the exact lines.

Before you merge anything, run all the checks:

```bash
npm run typecheck && npm run lint && npx vitest run
```

> [!TIP]
> To see the phone layout, open the app in a browser at phone size, or use an iPhone in the browser's device mode. Add `AntonisMail/1.1` to the user agent to test the app-only features.

## Backups

> [!NOTE]
> The backup and restore-test workflows read the Cloudflare account ID from the `CLOUDFLARE_ACCOUNT_ID` repository secret. Add it (with the token secret in BACKUP.md) before turning them on.

| What | When | Where to look |
| --- | --- | --- |
| Backup of the mail database | Sundays, 03:17 UTC | GitHub → Actions → *Weekly mail backup*, and R2 → `openinbox-mail/backups/` |
| Restore test: the newest backup loaded into a throwaway copy and checked | Sundays, 04:17 UTC | GitHub → Actions → *Weekly restore test* |

You can run either one at any time with **Run workflow**. For the backup, the repo needs the secret `CLOUDFLARE_BACKUP_TOKEN`. [BACKUP.md](BACKUP.md) explains how to set it up and how to restore a backup.

## Update from the original project

This repo is a copy, not a fork, so a normal `git merge` won't work. Instead, I apply the original project's changes as a patch. Then I keep my own features where the two clash, and run every check. `CLAUDE.md` has the exact steps. The last update brought in the original project up to commit `9488ea3`.

> [!WARNING]
> Never rename a database migration that has already run. The server tracks migrations by file name, so a renamed file would run again.

## Folders

```text
src/worker/        the server: API, incoming mail, sending, timed jobs
src/web/           the web app (React)
  pages/mail/      the mail screens; PhoneList.tsx and PhoneSheet.tsx are the phone layout
  lib/phone.ts     phone helpers: layout switch, haptics, keyboard size
  lib/cache.ts     instant start in the iPhone app
src/shared/        code that both sides use
test/              unit and integration tests, plus the local test servers
scripts/           the backup script and helper scripts
.github/           the backup, restore test, PR checks and Dependabot
FORFUTURE/         a ready plan to run a second copy for a future company
assets/antonis/    the screenshots in this README
```

## Plans for later

**[FORFUTURE/](FORFUTURE/README.md)** has a full plan for a future company with my friends. It sets up a second, separate copy of this server on the company's own domain and Cloudflare account. It includes a script that switches all the settings in one step.

## Credits and license

OpenInbox was created by [sums001](https://github.com/sums001/OpenInbox) and its contributors, under the [MIT license](LICENSE). My changes are built on top of their work and are under the same license.

> [!CAUTION]
> Never put passwords, API keys or the recovery key in this repo or in a chat. Type them only into OpenInbox, Cloudflare, Resend or GitHub's secret settings.
