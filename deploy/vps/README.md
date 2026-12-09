# Putting shops on our own server

One server runs many businesses. Each gets its own database (with its own password), its own
settings file and keys, its own three services and its own two web addresses. Nothing is shared
between them except the code.

**Status:** first run on a real server 4 Dec 2026 (The Hanger, thehanger.in): setup, update, add-shop and
backups all worked as written.

## The server

- A **new** server used for nothing else. Never one that also runs trading or other client systems.
- Ubuntu 24.04, 2 CPU and 8 GB for a few demos and the first shops. Each business needs roughly
  0.5 GB of memory when quiet (an estimate, not yet measured).
- Two web addresses per business (shop and staff), both pointing at the server's IP address.

## Steps

On the PC, in Git Bash, from the repository:

    bash deploy/vps/pack.sh
    scp hanger.tar.gz deploy/vps/setup-server.sh deploy/vps/update.sh root@SERVER:

On the server, once:

    bash setup-server.sh
    bash update.sh hanger.tar.gz

Then one command per business. A demo, with their own name on it:

    bash /opt/hanger/app/deploy/vps/add-shop.sh --slug demo --shop demo.example.com \
      --staff demo-staff.example.com --demo \
      --name "Their Shop" --city "Their City" --line "Western wear"

A real business:

    bash /opt/hanger/app/deploy/vps/add-shop.sh --slug theirshop --shop shop.theirs.in \
      --staff staff.theirs.in --cert-email you@example.com \
      --owner-name "Owner Name" --owner-email owner@theirs.in

Then put their own keys in `/etc/hanger/theirshop.env` (see `server/.env.example`).

## Later updates

    bash deploy/vps/pack.sh            # on the PC
    scp hanger.tar.gz root@SERVER:
    bash /opt/hanger/app/deploy/vps/update.sh hanger.tar.gz

## Demo mode

`--demo` fills the shop with sample pieces and orders. No WhatsApp is connected: website sign-in
codes appear on the screen, and the photo studio and stylist use plain stand-ins. The website says
it is a demo and search engines are told to skip it. Anyone with the link can sign in as any phone
number, so a demo must never hold real customer details.

`--cert-email` is optional. Let's Encrypt no longer sends expiry emails and certbot renews by itself,
so without it no address leaves the server. Running add-shop accepts Let's Encrypt's terms.

## Backups

Once per server, with the public half of a key made on the PC that keeps the copies:

    ssh-keygen -t ed25519 -N "" -C hanger-backup -f ~/.ssh/hanger_backup      # on the PC
    bash /opt/hanger/app/deploy/vps/install-backups.sh "$(cat hanger_backup.pub)"   # on the server

Every night at 02:30 IST each shop gets one archive in `/var/backups/hanger` (database, uploaded photos
and its settings file, which holds the key that unlocks the staff two-step secrets), kept 14 days. The
backup key can only list and download archives. On the PC, `deploy/pc/pull-backups.ps1` copies new
archives to `C:\Backups\hanger`, checks each against the server's SHA-256, keeps 60 days and logs to
`pull.log` (a WARNING line when the newest archive is over two days old); the "Hanger backups"
scheduled task runs it every 6 hours and at sign-in. The archives hold the shop's keys and customer
details: keep that folder off cloud sync.

Restore one shop:

    tar -xf thehanger-YYYYMMDD-HHMMSS.tar -C /tmp/r
    mongorestore --uri="<admin uri>" --archive=/tmp/r/db.archive.gz --gzip --drop
    tar -xzf /tmp/r/uploads.tar.gz -C /var/lib/hanger/<slug>/uploads     # and settings.env -> /etc/hanger/<slug>.env

## Not covered yet

- Monitoring and alerts.
- Removing a shop.

## Hardening (after setup; safe to run again)

    bash /opt/hanger/app/deploy/vps/harden.sh

Hides nginx's version, turns off TLS 1.0/1.1, adds per-address limits on sign-in (10 a minute) and the
API, HSTS on the shop sites, fail2ban (SSH, and sign-in floods), and keeps only the newest 2 copies of
each shop's settings file. Saves the nginx files first and prints how to undo. The API itself listens on
127.0.0.1 only (HOST, default), so nothing outside reaches its port even if the firewall changes.

## Encrypted backups

Once, on the PC: `bash deploy/pc/backup-key.sh` makes `C:/Backups/hanger-key/backup-private.pem` (stays
on the PC, plus a second copy somewhere safe: without it no backup can be opened) and
`backup-public.pem`. Copy the public one to the server:

    scp C:/Backups/hanger-key/backup-public.pem root@SERVER:/etc/hanger/backup-public.pem

From the next night, backup.sh locks every archive with it. `bash deploy/pc/check-backup.sh` opens the
newest copy on the PC and checks every part; `--extract DIR` leaves the files ready for a restore.

## Restore test

    bash /opt/hanger/app/deploy/vps/restore-test.sh thehanger

Dumps the shop's database, restores it into a throwaway MongoDB on another port, compares every
collection's count, and removes it all. The live database is only read. Run it after big changes and
every month or so.
