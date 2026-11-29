# Putting shops on our own server

One server runs many businesses. Each gets its own database (with its own password), its own
settings file and keys, its own three services and its own two web addresses. Nothing is shared
between them except the code.

**Status: these scripts have not been run on a real server yet.** Treat the first run as a test.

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
      --staff demo-staff.example.com --cert-email you@example.com --demo \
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

## Not covered yet

- Backups. Before a real business goes live, schedule `mongodump` and the uploads folder to a
  place off this server, and try a restore.
- Monitoring and alerts.
- Removing a shop.
