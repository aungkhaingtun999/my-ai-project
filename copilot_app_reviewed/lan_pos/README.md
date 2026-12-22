# LAN POS — single-host offline-first foundation

The LAN POS uses one Host-local SQLite file as the operational write authority. Staff browser devices call the Host API; browsers do not write SQLite directly.

## Host setup

Python 3.10+ standard library only. Configure environment variables outside source control:
- `TENANT_ID`, `TENANT_NAME`
- `HOST_SIGNING_SECRET` (32+ random characters)
- `DB_PATH` (absolute local fixed-disk path)
- `ADMIN_PIN` (8+ characters) and `DEVICE_KEY` (16+ characters) for one-time bootstrap
- `HOST_BIND` and `PORT`

Run `python host/service.py bootstrap`, then `python host/service.py`. The default bind is localhost; only expose to a trusted LAN after HTTPS, unique staff/device credentials, revocation, rate limiting and firewall controls are implemented.

## Guarantees in the test foundation

- SQLite WAL and one serialized Host writer.
- Tenant-scoped staff/device identities and short-lived signed sessions.
- Checkout stock decrement, invoice counter, payment reconciliation, sale lines, stock movement and audit record in one transaction.
- Client-generated transaction UUID with exact-payload idempotent replay.
- Safe SQLite backup API plus integrity check.
- Common UNC/SMB/NFS/network database paths rejected.

Run `python tests/verify.py` from this folder. The included test passed in the local review environment.

## Not implemented

- Neon sync / cloud replication / conflict resolution.
- Unique credential rotation UI and robust staff/device enrollment.
- HTTPS/TLS and production LAN security.
- Refunds, FEFO lots, receipt printing and real payment gateway charging.
- Durable guaranteed offline queue; browser localStorage is best-effort only.

Do not use for real transactions until the remaining security and operational work is complete.
