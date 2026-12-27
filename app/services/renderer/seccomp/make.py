"""Makes renderer.json: Docker's default seccomp profile, plus the three calls that
Chromium's sandbox needs (ADR-006, spike 3).

    python make.py            # writes renderer.json

Docker's own file has rules that apply only with a certain capability or processor.
Docker understands those conditions, but a Kubernetes node ignores them, and would
then allow `mount`, `bpf` or loading kernel modules to everyone. So they're worked out
here, for a container without any capability, and the result means the same to both."""
import json
from pathlib import Path

HERE = Path(__file__).parent
EXTRA = ["clone", "unshare", "chroot"]
PROCESSORS = {"amd64", "x86", "x32", "arm64", "arm"}
ARCHITECTURES = ["SCMP_ARCH_X86_64", "SCMP_ARCH_X86", "SCMP_ARCH_X32", "SCMP_ARCH_AARCH64", "SCMP_ARCH_ARM"]


def applies(rule):
    includes = rule.get("includes", {})
    return not includes.get("caps") and (not includes.get("arches") or PROCESSORS & set(includes["arches"]))


def make(default):
    rules = [{key: rule[key] for key in ("names", "action", "args", "errnoRet") if key in rule}
             for rule in default["syscalls"] if applies(rule) and rule["names"] != ["clone"]]
    rules.append({"names": EXTRA, "action": "SCMP_ACT_ALLOW"})
    return {"defaultAction": default["defaultAction"], "defaultErrnoRet": default["defaultErrnoRet"],
            "architectures": ARCHITECTURES, "syscalls": rules}


if __name__ == "__main__":
    profile = make(json.loads((HERE / "docker-default.json").read_text()))
    (HERE / "renderer.json").write_text(json.dumps(profile, indent=1) + "\n", newline="\n")
