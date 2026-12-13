# Story Swap Club

A play place lends story figures for a few days. Guests reserve on their phone
and pay at the front desk; staff run the desk from the same page.

Static files, no build step. Data and sign-in live in Supabase.

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The whole app |
| `config.js` | Which Supabase project to talk to (publishable key only) |
| `supabase/migrations/` | The database: tables, who may do what, the two guest functions |
| `design/mockup.html` | The original design mockup, with sample data |

## How it works

- **Guests** have no account. They see the shelf (`shelf()`) and reserve
  (`checkout()`); they can never read rentals or payments, which hold names and
  phone numbers. A reservation nobody collects within the hold window (two
  hours by default) lapses and the figure goes back on the shelf.
- **Staff** sign in with an emailed link at `#staff`. Admins hand figures over,
  take returns, issue late fees, and manage figures, locations and other
  admins. Superusers also change roles and the rental rules.
- **Money** is taken at the desk. Billing is a record of it; nothing is charged
  online yet.
- **Codes**: each figure has a printable QR code that opens checkout with that
  figure on the box (`?f=<figure id>`).

## One-time setup in the Supabase dashboard

1. Authentication → URL Configuration: set the Site URL to where this is
   hosted and add the same address to Redirect URLs, or sign-in links land on
   the wrong page.
2. Authentication → Emails: connect an email provider (custom SMTP). The
   built-in sender is rate-limited and meant for testing only.
3. Add the first superuser (SQL editor):
   `insert into staff (email, name, role) values ('you@example.com', 'Your name', 'superuser');`

## Moving to its own repository

Copy this folder to the root of the new repo. Nothing in it refers to the site
it currently lives in.
