# A sales demo on Vercel

For showing the system to a prospect only. Real shops go on a server of their own (`deploy/vps`).

Two Vercel projects from this repository, plus a free MongoDB Atlas database:

| Project | Root directory | What it is |
| --- | --- | --- |
| server | `/` (repository root) | API + staff app, one function (`api/index.mjs`, `vercel.json`) |
| shop | `store` | the website (Next.js) |

What does not work on Vercel, by design (nothing runs in the background there):

- Queued jobs wait: no WhatsApp sends, photo studio results, broadcasts or follow-ups.
- A photo added during the demo is kept only until Vercel recycles the function.
- Live updates in Chats reconnect every minute.

Browsing the website, signing in with the on-screen code, the bag, orders, the counter, stock,
catalogue, invoices, reports, buying and customers all work.

## Steps

1. Atlas: a free (M0) cluster in Mumbai (AWS ap-south-1), a database user, and Network Access
   0.0.0.0/0 (Vercel has no fixed address). Copy its connection string.
2. Put it in `deploy/vercel/.env.vercel` (this PC only) with `/hanger_demo` as the database.
3. Vercel, server project: import the repository, root `/`, framework Other, paste `.env.vercel`.
4. Vercel, shop project: import it again, root `store`, framework Next.js, with
   `HANGER_API_URL` = the server project's address and `SITE_URL` = this project's address.
5. Fill `PUBLIC_BASE_URL` / `PUBLIC_STORE_URL` in `.env.vercel` and on Vercel, redeploy, then fill
   the database from this PC (prints the logins and the owner's two-step key):

       powershell -File deploy/vercel/seed.ps1 -Name "Their Shop" -City "Their City" -Line "Western wear"

`deploy/vercel/media` holds our own drawings of the sample pieces (made by `seedDemo.js`).
