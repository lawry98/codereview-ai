# UI proposals

Ideas from the interface redesign that the application does not support today. None of them is built, and the
interface does not hint at them. Each one names what it would need, so it can be judged on its own.

## Worth doing first

| Proposal | Why | What it needs |
| --- | --- | --- |
| Record the demo examples with a real model | The bundled recordings come from the Mock provider, which only matches patterns, so they miss most of the planted bugs. The demo undersells the reviewer | A provider key and `npm run record -- --live`. No interface work |
| Show the diff for GitHub reviews | GitHub runs list each finding with a link to its lines, because the browser never receives the source. Demo and pasted code already show findings in the code | The changed files' patches in the event stream, or a read-only route that fetches them |
| Keep a finished review after a reload | Reloading `/` loses the review, although its share link still works | Replacing the address with `/r/<id>` when a run finishes. It puts the share id in the browser history, which is a product decision |

## Findings

- **A short title for each finding.** Lists show the start of the issue text. A `title` field in the finding schema
  would make them easier to scan.
- **Dismiss, resolve or comment.** Needs stored state for each finding, and so an identity for the person who sets it.
- **Post to the pull request from the web.** The GitHub App can already post reviews. The web app would need sign-in and
  permission checks.

## Product areas that need accounts and storage

- **Review history and a dashboard over time.** Runs are stored under unguessable ids and expire. Nothing lists them.
- **Connected repositories and a pull request list.** Needs GitHub sign-in and an installation picker.
- **A settings page.** Today's options (multi-agent review, own key, theme, shortcuts) sit where they are used.

## Smaller additions

- **Exact file links on pull requests.** Needs the head commit in the run's events.
- **A cost for each run.** Token usage is already shown. A price needs the model's rates in the result.
- **What this server runs.** `/api/health` knows the provider and the sandbox state. One line on the start page could
  say so.
