"""Docker's default seccomp profile, plus only what Chromium's namespace sandbox needs."""
import json, sys
p = json.load(open(sys.argv[1]))
p["syscalls"].append({"names": ["clone", "unshare"], "action": "SCMP_ACT_ALLOW", "comment": "create user namespaces for Chromium's sandbox"})
p["syscalls"].append({"names": ["chroot"], "action": "SCMP_ACT_ALLOW", "comment": "only has effect inside the sandbox's own user namespace"})
json.dump(p, open("seccomp.json", "w"), indent=1)
