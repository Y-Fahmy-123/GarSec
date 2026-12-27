"""One JSON line per event, like the API's log. Callers pass identifiers and
outcomes only: never tokens, email addresses or message bodies (SC-X.9)."""
import json
import sys
from datetime import datetime, timezone


def log(event, **fields):
    at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    # In one piece, so that two threads can't end up on one line.
    sys.stderr.write(json.dumps({"at": at, "event": event, **fields}, default=str) + "\n")
    sys.stderr.flush()
