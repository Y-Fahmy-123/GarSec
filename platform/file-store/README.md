# File store check

Proves that the file store does what [ADR-007](../../docs/adr/ADR-007-file-storage.md) and [ADR-011](../../docs/adr/ADR-011-file-store.md) need: limited accounts, short-lived download links, encryption on disk, and clean-up. Our result is in [`output.txt`](output.txt).

Run it again **before every upgrade** of the file store. In PowerShell, from this folder:

```powershell
$env:FILES_ADMIN_USER = "files-admin"
$env:FILES_ADMIN_PASSWORD = docker run --rm alpine:3 sh -c "head -c 24 /dev/urandom | base64"
$env:FILES_MASTER_KEY = docker run --rm alpine:3 sh -c "head -c 32 /dev/urandom | base64"
docker compose up -d files
docker compose run --rm check
docker compose down -v
```

It takes one to six minutes, because clean-up runs in the background. The passwords exist only in that window; nothing is written to a file.

**Read the pairs.** Every "refused" check has a partner that must be allowed, and the encryption check first proves that an unencrypted file *can* be found on disk. Without those, a store that's simply broken would pass.
